'use strict';
// Searches can take much longer than updating an established pose. The two
// workers exchange a single transferable at a time. A late search can suggest
// a pose, but only the tracking pass on the current frame can publish one.
let api,dst,candidates,count=0,peer=null,waiting=0,epoch=0,delay=0,serial=0;
function disconnect(){
   if(peer)peer.close();
   peer=null;waiting=0;epoch++;
}
function install(port,isScout){
   peer=port;
   if(isScout){
      port.onmessage=({data:d})=>{
         try{
            const t=performance.now();
            api.reset();api.omit(d.ignore);dst.set(d.pixels);
            const mask=api.process(d.w,d.h,d.seek,1);
            if(mask<0)throw Error('Invalid camera dimensions');
            const hint=candidates.slice();
            port.postMessage({epoch:d.epoch,n:d.n,mask,hint,ms:performance.now()-t},[hint.buffer]);
         }catch(_){port.postMessage({failed:true})}
      };
   }else{
      port.onmessage=({data:d})=>{
         if(d.failed)return disconnect();
         if(d.epoch!==epoch||waiting!==d.n)return;
         delay=d.ms;waiting=0;
         if(d.mask&&serial-d.n<8){
            candidates.set(d.hint);api.accept(d.mask);
         }
      };
   }
}
self.onmessage=async ({data})=>{
 try{
   if(data.bytes){
     const {instance}=await WebAssembly.instantiate(data.bytes,{});
     api=instance.exports;dst=new Uint8Array(api.memory.buffer,api.buffer(),4*1024*1024);
     count=data.refs.length;
     candidates=new Float32Array(api.memory.buffer,api.proposals(),count*8);
     for(const ref of data.refs){
       dst.set(ref.data);
       if(api.addTarget(ref.width,ref.height)<0)throw Error('The painting data is invalid.');
     }
     if(data.port)install(data.port,true);
     self.postMessage({ready:true});return;
   }
   if(data.port){install(data.port,false);return}
   if(data.disconnect){disconnect();return}
   if(data.reset){epoch++;waiting=0;api.reset();return}
   const {pixels,w,h,seek,dt}=data;
   const start=performance.now();serial++;
   if(waiting&&serial-waiting>48)disconnect();
   dst.set(pixels);
   const mask=api.process(w,h,peer?0:seek,dt);
   if(mask<0)throw Error('The camera analysis size was invalid.');
   if(peer&&seek&&!waiting&&mask!==((1<<count)-1)){
      waiting=serial;
      peer.postMessage({pixels,w,h,seek,epoch,n:serial,ignore:mask},[pixels.buffer]);
   }
   const poses=new Float32Array(api.memory.buffer,api.results(),count*32).slice();
   const fields=new Uint8Array(api.memory.buffer,api.fields(),count*2080).slice();
   self.postMessage({mask,poses,fields,parallel:!!peer,searchMS:delay,ms:performance.now()-start},[poses.buffer,fields.buffer]);
 }catch(e){self.postMessage({error:e.message||'Tracking is unavailable.'})}
};
