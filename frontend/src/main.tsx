import React, {useState} from 'react'
import {createRoot} from 'react-dom/client'
import './style.css'

function App(){
  const [question,setQuestion]=useState('What is your return policy?')
  const [answer,setAnswer]=useState('')
  const [status,setStatus]=useState('Ready')
  const [route,setRoute]=useState('—')
  const [id,setId]=useState('')
  const [busy,setBusy]=useState(false)
  async function run(e:React.FormEvent){
    e.preventDefault()
    setBusy(true);setAnswer('');setId('');setRoute('—');setStatus('Connecting')
    try{
      const r=await fetch('/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:question}]})})
      setId(r.headers.get('x-request-id')??'')
      if(!r.ok||!r.body){setStatus(r.status===503?'Both mocks unavailable':'Request failed');return}
      const reader=r.body.pipeThrough(new TextDecoderStream()).getReader()
      let pending=''
      setStatus('Streaming')
      while(true){
        const chunk=await reader.read()
        if(chunk.done){setStatus('Incomplete');return}
        pending+=chunk.value
        const frames=pending.split('\n\n')
        pending=frames.pop()!
        for(const frame of frames){
          const data=frame.slice(6)
          if(data==='[DONE]'){setStatus('Complete');return}
          const event=JSON.parse(data)
          setRoute(r.headers.get('x-attempts')==='2'?'Mock A → '+event.provider:event.provider)
          setAnswer(a=>a+event.text)
        }
      }
    }catch{setStatus('Connection interrupted')}
    finally{setBusy(false)}
  }
  return <main>
    <header><b>Token<span>+</span></b><small>LOCAL SIMULATION</small></header>
    <h1>Stream inspector</h1>
    <p>Ask the sample store about returns or order tracking.</p>
    <form onSubmit={run}><label htmlFor="prompt">Support question</label>
      <input id="prompt" value={question} maxLength={2048} onChange={e=>setQuestion(e.target.value)}/>
      <button disabled={busy||!question.trim()}>{busy?'Waiting…':'Send request →'}</button>
    </form>
    <section><div><strong>Response</strong><span role="status">{status}</span></div>
      <article>{answer||'The streamed answer will appear here.'}</article>
      <div>Provider path <b>{route}</b></div><code>{id}</code>
    </section>
    <p>To test failover, stop Mock A and send again. No live model or billing is connected.</p>
  </main>
}
const root=createRoot(document.getElementById('root')!)
if(location.pathname==='/demo'){
  void import('./demo.tsx').then(({Demo})=>root.render(<Demo/>))
}else if(location.pathname==='/console'){
  void import('./console.tsx').then(({Console})=>root.render(<Console/>))
}else if(location.pathname==='/support'){
  void import('./support.tsx').then(({Support})=>root.render(<Support/>))
}else root.render(<App/>)
