import {openAtlas} from '../../src/runtime.ts';
import {DeterministicTestProvider} from './providers.ts';
// Subprocess-only fault injection at real production method boundaries.
// Never imported by production, no secrets or external calls.
const [dbPath,mode]=process.argv.slice(2);
if(!dbPath||!['dispatch','admission','embedding','batch','prepared','publication','contend'].includes(mode))throw new Error('invalid crash probe');
const provider=new DeterministicTestProvider(256);
const r=openAtlas({dbPath,provider});
if(mode==='dispatch'){
 const original=r.store.nextDispatch.bind(r.store);
 r.store.nextDispatch=(...args)=>{const job=original(...args);if(job)process.exit(73);return job};
}
if(mode==='admission')r.store.bindNativeTask=()=>{process.exit(73)};
if(mode==='embedding')provider.embed=async()=>{process.exit(73)};
if(mode==='batch'){
 const original=r.provider!.embed.bind(r.provider);
 let calls=0;
 r.provider!.embed=async(...args)=>{if(++calls===2)process.exit(73);return original(...args)};
}
if(mode==='prepared')r.store.commitGeneration=()=>{process.exit(73)};
if(mode==='publication'){
 const original=r.store.commitGeneration.bind(r.store);
 r.store.commitGeneration=(...args)=>{original(...args);process.exit(73)};
}
try{
 await r.manager.runNextJob();throw new Error('expected crash or contention');
}catch(error){
 if(mode==='contend' && (error as {code?:string}).code==='CONFLICT'){r.close();process.exit(75)}
 throw error;
}finally{r.close()}

