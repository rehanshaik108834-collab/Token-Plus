import {displayText} from './privacy.ts'

// Normalize the simulator's SSE protocol before replay or placeholder restoration.
// A broken response must never acquire a synthetic completion marker.
export async function* events(stream:ReadableStream<Uint8Array>,mapping:Map<string,string>){
  const decode=new TextDecoder('utf-8',{fatal:true})
  const display=displayText(mapping)
  let pending='',provider='',done=false,visible=false,bytes=0,frames=0
  const frame=(text:string)=>'data: '+JSON.stringify({provider,text})+'\n\n'
  for await(const chunk of stream){
    bytes+=chunk.length
    if(bytes>32768) throw Error('Response too large')
    pending+=decode.decode(chunk,{stream:true})
    pending=pending.replaceAll('\r\n','\n')
    for(let split;(split=pending.indexOf('\n\n'))>=0;){
      const line=pending.slice(0,split)
      pending=pending.slice(split+2)
      if(!line||line.startsWith(':')) continue
      if(done||!line.startsWith('data: ')||++frames>256) throw Error('Invalid stream')
      const data=line.slice(6)
      if(data==='[DONE]'){done=true;continue}
      const event=JSON.parse(data)
      if(typeof event.text!=='string'||typeof event.provider!=='string'||
        !/^[\w -]{1,40}$/.test(event.provider)) throw Error('Invalid event')
      provider=event.provider
      const rendered=display(event.text)
      if(rendered){visible=true;yield frame(rendered)}
    }
  }
  pending+=decode.decode()
  if(!done||pending.trim()||!provider) throw Error('Incomplete stream')
  const tail=display('',true)
  if(!visible&&!tail) throw Error('Empty stream')
  if(tail) yield frame(tail)
  yield 'data: [DONE]\n\n'
}
