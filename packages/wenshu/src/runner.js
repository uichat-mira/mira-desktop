import fs from 'node:fs'
import path from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const bundled = typeof __WENSHU_BUNDLED__ !== 'undefined'
export const runtimeDirectory = bundled
  ? path.join(__dirname, 'wenshu')
  : fileURLToPath(new URL('../', import.meta.url))
export const wenshuSkills = ['docx', 'xlsx', 'pptx', 'pdf'].map(format => ({
  format,
  name: 'wenshu-' + format,
  file: path.join(runtimeDirectory, 'skills', 'wenshu-' + format, 'SKILL.md'),
}))
export const sdk = path.join(runtimeDirectory, bundled ? 'pptx-sdk.cjs' : 'src/pptx-sdk.cjs')
const worker = path.join(runtimeDirectory, 'python', 'worker.py')
const deckWorker = path.join(
  runtimeDirectory,
  bundled ? 'deck.cjs' : 'src/deck.js',
)

export function checkWenshu(python, signal) {
  if (
    ![
      worker,
      deckWorker,
      ...wenshuSkills.map(skill => skill.file),
      sdk,
      path.join(runtimeDirectory, 'python/professional.py'),
      path.join(runtimeDirectory, 'python/check.py'),
      path.join(runtimeDirectory, 'requirements.txt'),
    ].every((file) => fs.existsSync(file))
  )
    return Promise.resolve('resources')
  return new Promise((resolve) => {
    execFile(
      python,
      ['-I', '-B', path.join(runtimeDirectory, 'python/check.py')],
      { signal, windowsHide: true },
      (error, stdout) => {
        if (error)
          return resolve(error.code === 'ENOENT' ? 'python' : 'dependencies')
        resolve(stdout.trim() || undefined)
      },
    )
  })
}

// Never expose a shell, executable selector or arbitrary source string through MCP.
function invoke(python, job, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const deck = job.name === 'pptx_create'
    const proc = spawn(
      deck ? process.execPath : python,
      deck ? [deckWorker] : ['-I', '-B', worker],
      {
        detached: process.platform !== 'win32',
        windowsHide: true,
        cwd: job.temp,
        env: Object.fromEntries(
          [
            'PATH',
            'SystemRoot',
            'TEMP',
            'TMPDIR',
            'LANG',
            'HOME',
          ]
            .filter((k) => process.env[k])
            .map((k) => [k, process.env[k]]),
        ),
      },
    )
    let result = '',
      error = '',
      failure
    // Cancel the worker process group on POSIX.
    function stop() {
      if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null)
        return
      if (process.platform === 'win32') return proc.kill('SIGKILL')
      try {
        process.kill(-proc.pid, 'SIGKILL')
      } catch (e) {
        if (e.code !== 'ESRCH') failure = e
      }
    }
    signal.addEventListener('abort', stop, { once: true })
    proc.on('error', (e) => {
      failure = e
    })
    proc.stdin.on('error', (e) => {
      failure ??= e
    })
    proc.stdout.setEncoding('utf8').on('data', (chunk) => {
      result += chunk
      if (result.length > 8000000) {
        failure = Error('Output too large')
        proc.kill('SIGKILL')
      }
    })
    proc.stderr.setEncoding('utf8').on('data', (chunk) => {
      error = (error + chunk).slice(-1500)
    })
    proc.on('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (signal.aborted) return reject(signal.reason)
      if (failure || code !== 0)
        return reject(failure || Error(error || 'Worker failed: ' + code))
      try {
        resolve(JSON.parse(result))
      } catch (e) {
        reject(e)
      }
    })
    proc.stdin.end(JSON.stringify(job))
  })
}

export function workspace(root, python) {
  if (!path.isAbsolute(root) || !fs.statSync(root).isDirectory())
    throw Error('Absolute workspace required')
  root = fs.realpathSync(root)
  function resolve(name) {
    const parts = name.split(/[\\/]/)
    if (
      parts.some((x) => !x || x === '.' || x === '..' || /[:\x00-\x1f]/.test(x))
    )
      throw Error('Invalid workspace path')
    if (parts[0].startsWith('.wenshu-')) throw Error('Private staging area')
    const file = path.join(root, ...parts)
    if (fs.realpathSync(path.dirname(file)) !== path.dirname(file))
      throw Error('Linked directory refused')
    return file
  }
  return async (name, args, signal) => {
    const output = args.output && resolve(args.output)
    if (output && fs.existsSync(output))
      throw Error('Output exists; choose a new path')
    const temp = fs.mkdtempSync(path.join(root, '.wenshu-'))
    try {
      let index = 0,
        size = 0
      function stage(value) {
        const file = resolve(value)
        const info = fs.lstatSync(file)
        if (
          !info.isFile() ||
          info.nlink !== 1 ||
          (size += info.size) > 128 * 1024 * 1024
        )
          throw Error('Invalid or oversized input')
        const staged = path.join(
          temp,
          String(++index) + path.extname(value).toLowerCase(),
        )
        fs.copyFileSync(file, staged, fs.constants.COPYFILE_EXCL)
        return staged
      }
      const data = { ...args }
      if (args.input) data.input = stage(args.input)
      if (args.inputs) data.inputs = args.inputs.map(stage)
      if (args.image) data.image = stage(args.image)
      if (output) data.output = path.join(temp, 'result' + path.extname(output))
      let result = await invoke(python, { name, data, temp }, signal)
      if (name === 'pptx_create')
        result = await invoke(
          python,
          { name: 'pptx_read', data: { input: data.output }, temp },
          signal,
        )
      signal.throwIfAborted()
      if (output) {
        if (resolve(args.output) !== output) throw Error('Directory changed')
        const info = fs.lstatSync(data.output)
        if (!info.isFile() || !info.size) throw Error('No valid artifact')
        // Same-volume hard link publishes exclusively, even on concurrent requests.
        if (name === 'page_preview')
          result.image = fs.readFileSync(data.output, 'base64')
        fs.linkSync(data.output, output)
        result.artifact = { path: args.output, bytes: info.size }
      }
      return result
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  }
}
