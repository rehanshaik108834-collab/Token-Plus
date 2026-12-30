import React,{useEffect,useRef,useState} from 'react'

const questions=['What is your return policy?','How do I request a refund?','How long do I have to return an item?']

export function Support(){
  const [message,setMessage]=useState(questions[0])
  const [text,setText]=useState('')
  const [status,setStatus]=useState('Ready')
  const [route,setRoute]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const session=useRef<{key:string;expiresAt:string}|undefined>(undefined)
  const active=useRef<AbortController|undefined>(undefined)
  useEffect(()=>{document.title='Token Plus · FAQ lab';return ()=>active.current?.abort()},[])
  async function send(e:React.FormEvent){
    e.preventDefault()
    if(busy) return
    const controller=new AbortController()
    active.current=controller
    const signal=controller.signal
    setText('');setBusy(true);setError('');setRoute('');setStatus('Connecting')
    try{
      if(!session.current||Date.parse(session.current.expiresAt)<=Date.now()){
        const r=await fetch('/v1/demo',{method:'POST',signal})
        if(!r.ok) throw Error('Demo unavailable. Try again in a minute.')
        session.current=await r.json()
      }
      const r=await fetch('/v1/chat/completions',{method:'POST',signal,
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.current!.key},
        body:JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:message}]})})
      if(!r.ok||!r.body){
        if(r.status===401) session.current=undefined
        const result=await r.json()
        throw Error(result.error.replaceAll('_',' '))
      }
      const mode=r.headers.get('x-faq-cache')
      setRoute(mode==='hit'?'Cached answer':mode==='joined'?'Shared stream':mode==='miss'?'New public answer':'Private request')
      setStatus('Streaming')
      const reader=r.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer=''
      while(true){
        const chunk=await reader.read()
        if(chunk.done){setStatus(signal.aborted?'Stopped':'Incomplete');return}
        buffer+=chunk.value
        const frames=buffer.split('\n\n')
        buffer=frames.pop()!
        for(const frame of frames){
          if(frame==='data: [DONE]'){setStatus('Complete');return}
          const event=JSON.parse(frame.slice(6))
          setText(previous=>previous+event.text)
        }
      }
    }catch(e){
      setStatus(signal.aborted?'Stopped':'Failed')
      if(!signal.aborted) setError(e instanceof Error?e.message:'Request failed')
    }finally{setBusy(false)}
  }
  return <main className="lab">
    <header><b>Token<span>+</span></b><small>FAQ LAB · SIMULATED STORE</small></header>
    <h1>Ask the support team</h1>
    <p>Choose a public question and ask twice to see the cache in action. Each tab gets its own 15-minute demo.</p>
    <div className="choices">{questions.map(q=><button type="button" key={q} disabled={busy} onClick={()=>setMessage(q)}>{q}</button>)}</div>
    <form onSubmit={send}>
      <label>Your question<input value={message} onChange={e=>setMessage(e.target.value)} required maxLength={2048} disabled={busy}/></label>
      {busy?<button key="stop" type="button" onClick={event=>{event.preventDefault();active.current?.abort();setStatus('Stopped')}}>Stop response</button>:<button key="ask" type="submit" disabled={!message.trim()}>Ask question →</button>}
    </form>
    <section><div><strong>Store reply</strong><span role="status">{status}</span></div>
      <article>{error||text||'Your answer will appear here.'}</article>
      <div>{route||'No request yet'}</div></section>
    <p>Only the three listed questions can be reused. Use made-up details. This simulator has no access to customer records.</p>
  </main>
}
