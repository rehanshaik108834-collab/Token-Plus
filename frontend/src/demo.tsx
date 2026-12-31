import React,{useEffect,useRef,useState} from 'react'
import {Activity,type ActivityData} from './activity.tsx'
type Session={key:string;expiresAt:string}
type Data=ActivityData&{refund?:{operation:string;state:string;attempt:number}}
const options=[
  ['','Normal request'],['timeout','Primary timeout'],['interrupt','Broken stream'],
  ['missing','Missing receipt'],['outage','Both providers fail'],['busy','Provider rate limit']
]
export function Demo(){
  const [session,setSession]=useState<Session>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [answer,setAnswer]=useState('')
  const [status,setStatus]=useState('')
  const [fault,setFault]=useState('')
  const [cap,setCap]=useState('50')
  const [refund,setRefund]=useState<Data['refund']>()
  const [version,update]=useState(0)
  const [now,time]=useState(Date.now())
  const request=useRef<AbortController|null>(null)
  const left=session?Math.max(0,Math.ceil((Date.parse(session.expiresAt)-now)/1000)):0
  useEffect(()=>{
    document.title='Token Plus · Interactive demo'
    const timer=setInterval(()=>time(Date.now()),1000)
    return ()=>{clearInterval(timer);request.current?.abort()}
  },[])
  async function run(action:()=>Promise<void>){
    setBusy(true);setError('')
    try{await action()}catch(e){setError(e instanceof Error?e.message:'Demo unavailable')}
    finally{setBusy(false)}
  }
  async function start(){
    const r=await fetch('/v1/demo',{method:'POST'})
    if(!r.ok) throw Error('Cannot create a demo. Try again in a minute.')
    setAnswer('');setStatus('');setRefund(undefined);setCap('50');setFault('')
    setSession(await r.json())
  }
  async function api(q='',body?:object):Promise<Data>{
    const r=await fetch('/v1/demo/activity?search='+encodeURIComponent(q),{method:body?'POST':'GET',
      headers:{authorization:'Bearer '+session!.key,'content-type':'application/json'},body:JSON.stringify(body)})
    const result=await r.json()
    if(!r.ok) throw Error(result.error.replaceAll('_',' '))
    return result
  }
  async function change(body?:object){
    const data=await api('',body)
    setRefund(data.refund)
    update(v=>v+1)
  }
  async function send(){
    setAnswer('');setStatus('Connecting…')
    const controller=new AbortController()
    request.current=controller
    try{
      const r=await fetch('/v1/chat/completions',{method:'POST',signal:controller.signal,
        headers:{authorization:'Bearer '+session!.key,'content-type':'application/json',...(fault?{'X-Demo-Fault':fault}:{})},
        body:JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:'What is your return policy?'}]})})
      if(!r.ok||!r.body){setStatus('Blocked · '+(await r.json()).error.replaceAll('_',' '));return}
      const reader=r.body.pipeThrough(new TextDecoderStream()).getReader()
      let pending=''
      while(true){
        const chunk=await reader.read()
        if(chunk.done){setStatus('Incomplete stream');return}
        pending+=chunk.value
        const frames=pending.split('\n\n')
        pending=frames.pop()!
        for(const frame of frames){
          if(frame==='data: [DONE]'){setStatus('Complete · '+r.headers.get('x-faq-cache'));return}
          const {text,provider}=JSON.parse(frame.slice(6))
          setStatus('Streaming · '+provider)
          setAnswer(s=>s+text)
        }
      }
    }catch(e){setStatus('Connection lost');throw e}finally{
      request.current=null
      update(v=>v+1)
      setTimeout(()=>update(v=>v+1),1000)
    }
  }
  return <main className="play">
    <header><b>Token<span>+</span></b><small>{left?Math.floor(left/60)+':'+String(left%60).padStart(2,'0')+' remaining':'INTERACTIVE DEMO'}</small></header>
    <h1>Test the AI gateway</h1>
    <p>Simulated providers and money. Each session has its own 15-minute workspace.</p>
    {error&&<p role="alert">{error}</p>}
    {!session||!left?<div className="box"><h2>{session?'Demo expired':'What happens when AI fails?'}</h2>
      <p>Set a budget, interrupt a response and check every charge. Then approve a sample refund.</p>
      <button disabled={busy} onClick={()=>run(start)}>Start demo</button></div>:
      <div className="play-grid">
        <div><fieldset className="box" disabled={busy}>
          <h2>Request simulator</h2>
          <label>Budget in rupees<input type="number" min="0" max="100" value={cap} onChange={e=>setCap(e.target.value)}/></label>
          <button disabled={!cap} onClick={()=>run(()=>change({action:'budget',cap:Math.round(Number(cap)*10000)}))}>Set budget</button>
          <hr/><label>Scenario<select value={fault} onChange={e=>setFault(e.target.value)}>{options.map(([id,label])=><option value={id} key={id}>{label}</option>)}</select></label>
          <p>“What is your return policy?”</p>
          <p>{fault?'Injected failures bypass the cache. Unconfirmed charges remain held.':'Run twice within one minute to see a cache hit.'}</p>
          <button onClick={()=>run(send)}>Run request</button>
          <p role="status">{status}</p><article>{answer}</article>
        </fieldset>
        <fieldset className="box" disabled={busy}>
          <h2>Sandbox refund</h2>
          <p>₹750 · Damaged order. The first attempt fails without moving money. The worker can retry once.</p>
          {!refund?<button onClick={()=>run(()=>change({action:'request'}))}>Request refund</button>:<>
            <strong>{refund.state} · {refund.attempt} attempts</strong><code>{refund.operation}</code>
            {refund.state==='pending'?['approve','reject'].map(action=><button key={action} onClick={()=>run(()=>change({action,operation:refund.operation}))}>{action}</button>):
              <button onClick={()=>run(()=>change())}>Refresh refund</button>}
          </>}
        </fieldset></div>
        <Activity load={api} version={version}/>
      </div>}
  </main>
}
