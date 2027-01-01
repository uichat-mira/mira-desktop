# Restore the original startup directory before loading any user files.
if (( ${+MIRA_ORIGINAL_ZDOTDIR} )); then
  export ZDOTDIR=$MIRA_ORIGINAL_ZDOTDIR
  unset MIRA_ORIGINAL_ZDOTDIR
else
  unset ZDOTDIR
fi
typeset -g _mira_workspace=$PWD
[[ ! -r ${ZDOTDIR-$HOME}/.zshenv ]] || source "${ZDOTDIR-$HOME}/.zshenv"
[[ -o interactive ]] || return

_mira_prompt() {
  emulate -L zsh
  local branch='' place='%~' git_part=''
  local -i width=$(( COLUMNS > 2 ? COLUMNS - 2 : 1 )) left
  if [[ $PWD == "$_mira_workspace" ]]; then
    place=workspace
  elif [[ $PWD == "$_mira_workspace"/* ]]; then
    place='workspace/%'$(( ${#${(s:/:)PWD}} - ${#${(s:/:)_mira_workspace}} ))'~'
  fi
  if (( $+commands[git] )); then
    branch=$(command git symbolic-ref --quiet --short HEAD 2>/dev/null)
  fi
  left=width
  if [[ -n $branch ]] && (( width >= 16 )); then
    (( left = width / 3 > 8 ? width / 3 : 8 ))
    # Prompt expansion reads psvar as literal text, including % and $().
    psvar[9]=$branch
    git_part="  %F{green}%$((width-left-2))<…<%9v%<<%f"
  fi
  PROMPT="%F{8}%${left}<…<${place}%<<%f${git_part}"$'\n'"%F{173}❯%f "
  RPROMPT=''
  return 0
}
precmd_functions+=(_mira_prompt)
