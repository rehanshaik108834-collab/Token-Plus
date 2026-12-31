import React,{useEffect,useState} from 'react'
import './activity.css'

export type ActivityData={
  budget:{cap:number;spent:number;held:number}
  alerts:string[]
  totals:{requests:number;errors:number;hits:number;p95:number|null}
  routes:{provider:string;calls:number;spent:number;health:string;missing:number}[]
  history:{id:string;trace:string;status:number;recorded:string;route:string;outcome:string;cache:string;elapsed:number;fault?:string
    events:{ms:number;event:string}[]
    attempts:{id:string;provider:string;maximum:number;actual:number|null;settled:boolean}[]}[]
}
const money=(n:number)=>'₹'+(n/10000).toLocaleString('en-IN',{maximumFractionDigits:4})
export function Activity({load,version=0}:{load:(q:string)=>Promise<ActivityData>;version?:number}){
  const [data,setData]=useState<ActivityData>()
  const [query,setQuery]=useState('')
  const [filter,apply]=useState('')
  const [refresh,bump]=useState(0)
  const [error,setError]=useState('')
  useEffect(()=>{
    let current=true
    setError('')
    load(filter).then(value=>{if(current)setData(value)}).catch(e=>{if(current)setError(e.message)})
    return ()=>{current=false}
  },[filter,version,refresh])
  const budget=data?.budget
  return <div className="activity">
    <div className="act-head"><h2>Project activity</h2><button type="button" onClick={()=>bump(v=>v+1)}>Refresh activity</button></div>
    {error&&<p role="alert">{error}</p>}
    {!data&&!error&&<p>Loading activity…</p>}
    {data&&budget&&<>
      <p>Lifetime budget · simulated INR</p>
      <div className="act-head"><strong>{money(budget.cap-budget.spent-budget.held)} available</strong><span>of {money(budget.cap)}</span></div>
      <div className="meter"><i style={{width:100*budget.spent/(budget.cap||1)+'%'}}/><i style={{width:100*budget.held/(budget.cap||1)+'%'}}/></div>
      <p>{money(budget.spent)} spent · {money(budget.held)} held</p>
      {data.alerts.map(a=><p role="alert" key={a}>{a}</p>)}
      <h3>Last 24 hours</h3>
      <div className="stats">{Object.entries({'Requests':data.totals.requests,'Not completed':data.totals.errors,
        'Cache hits':data.totals.hits,'p95 latency':data.totals.p95===null?'—':data.totals.p95+' ms'}).map(([k,v])=>
          <div key={k}>{k}<strong>{v}</strong></div>)}</div>
      <table><caption>Project attempts · current organization circuits</caption>
        <thead><tr><th>Provider</th><th>Calls</th><th>Settled</th><th>Health</th></tr></thead>
        <tbody>{data.routes.map(r=><tr key={r.provider}><td>{r.provider}</td><td>{r.calls}</td><td>{money(r.spent)}</td><td>{r.health}</td></tr>)}</tbody>
      </table>
      <h3>Request history</h3>
      <form onSubmit={e=>{e.preventDefault();apply(query.trim());bump(v=>v+1)}}>
        <input aria-label="Request or trace ID" placeholder="Request or trace ID" value={query} onChange={e=>setQuery(e.target.value)}/>
        <button>Find</button>{filter&&<button type="button" onClick={()=>{apply('');setQuery('')}}>Clear</button>}
      </form>
      {!error&&!data.history.length&&<p>{filter?'No matching request.':'No requests recorded yet.'}</p>}
      {!error&&data.history.map(r=><details key={r.id}>
        <summary><b>{r.route} · {r.outcome.replaceAll('_',' ')}</b> · {r.elapsed} ms · {new Date(r.recorded).toLocaleTimeString()}</summary>
        <p>HTTP {r.status} · Cache {r.cache}{r.fault?' · Injected '+r.fault:''}</p>
        <code>Request {r.id}</code><code>Trace {r.trace}</code>
        <ol>{r.events.map((e,i)=><li key={i}>{e.ms} ms · {e.event}</li>)}</ol>
        {r.attempts.map(a=><div className="attempt" key={a.id}><b>{a.provider}</b> · {money(a.maximum)} reserved · {a.actual===null?'Receipt missing':money(a.actual)+(a.settled?' settled':' reported')}<code>{a.id}</code></div>)}
      </details>)}
      <small>Latest 30 requests. Search by full ID. Refresh after settlement.</small>
    </>}
  </div>
}
