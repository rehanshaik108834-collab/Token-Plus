import {Activity} from './activity.tsx'
import React,{useState} from 'react'
import Keycloak from 'keycloak-js'
import './console.css'

const client=new Keycloak({url:'http://127.0.0.1:4280',realm:'token-plus',clientId:'tp-console'})
const redirectUri=location.origin+'/console'
type Membership={org:string;name:string;role:string}
type Profile={subject:string;canCreate:boolean;organizations:Membership[]}
type Project={id:string;name:string}
type Key={id:string;purpose:string;expiresAt:string}

async function api(path:string,body?:unknown,method=body?'POST':'GET'){
  await client.updateToken(30)
  const response=await fetch('/v1/'+path,{method,cache:'no-store',redirect:'error',
    headers:{Authorization:'Bearer '+client.token,'Content-Type':'application/json'},body:JSON.stringify(body)})
  const data=await response.json()
  if(!response.ok) throw Error(data.error?.replaceAll('_',' ')||'Request failed')
  return data
}

export function Console(){
  const [profile,setProfile]=useState<Profile>()
  const [busy,setBusy]=useState(true)
  const [error,setError]=useState('')
  const [org,select]=useState('')
  const membership=profile?.organizations.find(m=>m.org===org)
  async function load(id?:string){
    const me:Profile=await api('me')
    setProfile(me)
    select(id||me.organizations[0]?.org||'')
  }
  async function run(task:()=>Promise<void>){
    setBusy(true);setError('')
    try{await task()}catch(e){
      if(!client.token) setProfile(undefined)
      setError(e instanceof Error?e.message:'Session unavailable. Sign in again.')
    }finally{setBusy(false)}
  }
  React.useEffect(()=>{
    document.title='Token Plus · Workspaces'
    client.onAuthLogout=()=>{setProfile(undefined);select('')}
    client.onAuthRefreshError=()=>client.clearToken()
    client.onTokenExpired=()=>void client.updateToken(30).catch(()=>client.clearToken())
    window.onpageshow=e=>{if(e.persisted) location.reload()}
    void run(async()=>{
      if(await client.init({pkceMethod:'S256',flow:'standard',checkLoginIframe:false,redirectUri})) await load()
    })
  },[])
  function submit(task:(f:FormData)=>Promise<void>){
    return (e:React.FormEvent<HTMLFormElement>)=>{
      e.preventDefault()
      const form=e.currentTarget
      const f=new FormData(form)
      void run(async()=>{await task(f);form.reset()})
    }
  }
  return <main className="console">
    <header><b>Token<span>+</span></b><small>LOCAL WORKSPACE</small>
      {client.authenticated&&<button className="quiet" onClick={()=>{setProfile(undefined);void client.logout({redirectUri}).catch(()=>{client.clearToken();setError('Local session cleared. Check your Keycloak session.')})}}>Sign out</button>}
    </header>
    {error&&<p role="alert">{error}</p>}
    {!profile?<div className="welcome">
      <small>ORGANIZATION ACCESS</small>
      <h1>Your AI workspace</h1>
      <p>Manage projects, invite teammates and control provider access.</p>
      <p><a href="/demo">Try a 15-minute demo without signing in</a></p>
      <button disabled={busy} onClick={()=>client.login({redirectUri})}>{busy?'Checking session…':'Sign in with Keycloak →'}</button>
      <p className="hint">Local test accounts only. AI requests use simulators.</p>
    </div>:<>
      <h1>Workspaces</h1>
      <p>Signed in as <strong>{client.tokenParsed?.preferred_username}</strong></p>
      <label>Your account ID</label><code data-testid="subject">{profile.subject}</code>
      <fieldset disabled={busy}>
      {profile.organizations.length>0&&<><label htmlFor="workspace">Organization</label>
        <select id="workspace" value={org} onChange={e=>{select(e.target.value);setError('')}}>
          {profile.organizations.map(m=><option key={m.org} value={m.org}>{m.name} · {m.role}</option>)}
        </select></>}
      {membership&&<Workspace key={org} m={membership} run={run} submit={submit}/>}
      {profile.canCreate&&<form onSubmit={submit(async f=>{const created=await api('organizations',{name:f.get('name')});await load(created.org)})}>
        <label>New organization<input name="name" required maxLength={80}/></label><button>Create organization</button>
      </form>}
      <form onSubmit={submit(async f=>{
        const id=String(f.get('org')).trim().toLowerCase()
        await api('organizations/'+id+'/accept',{token:f.get('invite')})
        await load(id)
      })}>
        <h2>Join an organization</h2>
        <label>Organization ID<input required name="org" pattern="[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"/></label>
        <label>Invitation token<input type="password" required name="invite" autoComplete="off"/></label>
        <button>Accept invitation</button>
      </form>
      </fieldset>
    </>}
  </main>
}

type Submit=(task:(f:FormData)=>Promise<void>)=>(e:React.FormEvent<HTMLFormElement>)=>void
function Workspace({m,run,submit}:{m:Membership;run:(task:()=>Promise<void>)=>Promise<void>;submit:Submit}){
  const [projects,setProjects]=useState<Project[]>([])
  const [project,choose]=useState('')
  const [keys,setKeys]=useState<Key[]>([])
  const [invite,setInvite]=useState('')
  const [secret,setSecret]=useState('')
  const [notice,setNotice]=useState('')
  const [sharing,setSharing]=useState<boolean>()
  const [providers,setProviders]=useState<string[]>([])
  const base='organizations/'+m.org
  const owner=m.role==='owner'
  const manage=owner||m.role==='developer'
  async function refresh(id?:string){
    setSecret('');setKeys([]);choose('');setProjects([])
    const list:Project[]=await api(base+'/projects')
    setProjects(list)
    await loadKeys(id||list[0]?.id||'')
    if(owner) await loadProviders()
  }
  async function loadProviders(){
    const statuses=await Promise.all(['groq','gemini'].map(p=>api(base+'/providers/'+p)))
    setProviders(statuses.filter(p=>p.configured).map(p=>p.provider))
  }
  async function loadKeys(id:string){
    choose(id);setSecret('');setKeys([]);setNotice('')
    setSharing(undefined)
    if(id&&owner) setSharing((await api(base+'/projects/'+id+'/faq')).enabled)
    if(id&&manage) setKeys(await api(base+'/projects/'+id+'/keys'))
  }
  React.useEffect(()=>{void run(()=>refresh())},[])
  const path=base+'/projects/'+project
  async function changeKey(action:string,meals=false){
    const result=await api(path+'/keys'+action,meals?{purpose:'meals'}:{})
    await loadKeys(project)
    setSecret(result.key||'')
  }
  return <>
    <div className="panel"><small>{m.role.toUpperCase()}</small><h2>{m.name}</h2>
      <code data-testid="org">{m.org}</code>
      <div className="bar"><h3>Projects</h3><button className="quiet" onClick={()=>run(()=>refresh())}>Refresh projects</button></div>
      {projects.length?<select aria-label="Project" value={project} onChange={e=>run(()=>loadKeys(e.target.value))}>
        {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select>:<p>No projects available.</p>}
      {owner&&<form onSubmit={submit(async f=>{const result=await api(base+'/projects',{name:f.get('name')});await refresh(result.id)})}>
        <label>New project<input name="name" required maxLength={80}/></label><button>Create project</button>
      </form>}
      {owner&&project&&sharing!==undefined&&<div>
        <h3>Public FAQ sharing</h3>
        <p>{sharing?'Enabled · Only approved questions can share answers.':'Disabled · All questions go directly to the simulator.'}</p>
        <button onClick={()=>run(async()=>{
          const state=await api(path+'/faq',{enabled:!sharing},'PUT')
          setSharing(state.enabled)
        })}>{sharing?'Disable sharing':'Enable sharing'}</button>
      </div>}
      {manage&&project&&<>
        <h3>Application keys</h3>
        {keys.map(k=><div className="keyrow" key={k.id}><code>{k.purpose} · {k.id} · expires {new Date(k.expiresAt).toLocaleDateString()}</code>
          {['rotate','revoke'].map(op=><button key={op} className="quiet" onClick={()=>{
            if(confirm('Immediately '+op+' this key? Applications using it will lose access.')) void run(()=>changeKey('/'+k.id+'/'+op))
          }}>{op}</button>)}</div>)}
        <button onClick={()=>run(()=>changeKey(''))}>Issue key</button>
        <button className="quiet" onClick={()=>run(()=>changeKey('',true))}>Issue Nutrivo key</button>
        {secret&&<div className="result">Save this key now<code data-testid="secret">{secret}</code><button className="quiet" onClick={()=>setSecret('')}>Hide key</button></div>}
      </>}
    </div>
    {project&&(manage||m.role==='auditor')&&<Activity key={'activity'+path} load={q=>api(path+'/activity?search='+encodeURIComponent(q))}/>}
    {project&&<Refunds key={path} org={m.org} project={project} role={m.role} path={path+'/refunds'} run={run} submit={submit}/>}
    {project&&(manage||m.role==='auditor')&&<Budget key={project} path={path+'/budget'} owner={owner} run={run} submit={submit}/>}
    {owner&&<>
      <form onSubmit={submit(async f=>{
        setInvite('')
        const result=await api(base+'/invitations',Object.fromEntries(f))
        setInvite(result.token)
      })}>
        <h2>Invite a teammate</h2>
        <label>Recipient account ID<input name="subject" required/></label>
        <label>Role<select name="role"><option>developer</option><option>reviewer</option><option>auditor</option></select></label>
        <button>Create invitation</button>
        {invite&&<div className="result">Share this token and organization ID privately. Expires in 24 hours.<code data-testid="invite">{invite}</code>
          <button type="button" className="quiet" onClick={()=>setInvite('')}>Hide invitation</button></div>}
      </form>
      {project&&<form onSubmit={submit(async f=>{await api(path+'/developers',Object.fromEntries(f));setNotice('Project access updated.')})}>
        <h2>Project access</h2><p>{projects.find(p=>p.id===project)?.name}</p>
        <label>Developer account ID<input name="subject" required/></label>
        <label>Permission<select name="operation"><option value="grant">Grant access</option><option value="remove">Remove access</option></select></label>
        <button>Update access</button> <span role="status">{notice}</span>
      </form>}
      <div className="panel"><h2>Provider credentials</h2><p>Synthetic keys only. Chat uses simulators.</p>
        {['groq','gemini'].map(provider=><form key={provider} onSubmit={submit(async f=>{
          await api(base+'/providers/'+provider,Object.fromEntries(f),'PUT');await loadProviders()
        })}>
          <label>{provider} · {providers.includes(provider)?'Stored':'Empty'}<input name="apiKey" type="password" autoComplete="off" minLength={12} required/></label>
          <button>Save {provider}</button>
          {providers.includes(provider)&&<button type="button" className="quiet" onClick={()=>{
            if(confirm('Remove the stored '+provider+' credential?')) void run(async()=>{await api(base+'/providers/'+provider,undefined,'DELETE');await loadProviders()})
          }}>Remove</button>}
        </form>)}
      </div>
    </>}
  </>
}

type Balance={cap:number;held:number;spent:number;available:number;pending:{
  id:string;provider:string;maximum:number;requestId:string;createdAt:string
  state:'queued'|'checking'|'dead_letter'|'manual';checks:number;lastError:string|null;overdue:boolean
}[]}
const money=(units:number)=>'₹'+(units/10000).toLocaleString('en-IN',{maximumFractionDigits:4})
const units=(amount:FormDataEntryValue|null)=>Math.round(Number(amount)*10000)

function Budget({path,owner,run,submit}:{path:string;owner:boolean;run:(task:()=>Promise<void>)=>Promise<void>;submit:Submit}){
  const [balance,setBalance]=useState<Balance>()
  const [error,setError]=useState('')
  async function reload(){
    const value=await api(path)
    setBalance(value)
    setError('')
  }
  React.useEffect(()=>{void reload().catch(()=>setError('Could not load budget.'))},[path])
  return <div className="panel">
    <div className="bar"><h2>Project budget</h2><button className="quiet" onClick={()=>run(reload)}>Refresh budget</button></div>
    <p>Simulated INR · Lifetime cap</p>
    {error&&<p role="alert">{error}</p>}
    {balance&&<>
      <dl className="balances">
        {(['cap','held','spent','available'] as const).map(k=><div key={k}>
          <dt>{k}</dt><dd data-testid={'budget-'+k}>{money(balance[k])}</dd>
        </div>)}
      </dl>
      {owner&&<form onSubmit={submit(async f=>{
        await api(path,{cap:units(f.get('amount'))},'PUT')
        await reload()
      })}>
        <label>New cap in rupees<input name="amount" required type="number" step="0.0001" min="0" max="200000"/></label>
        <button>Update cap</button>
      </form>}
      {balance.pending.length>0&&<><h3>Missing usage reports</h3>
        <p>These holds remain reserved. Confirm charges only with a provider receipt.</p></>}
      {balance.pending.map(a=><div key={a.id}>
        <strong>{a.provider} · {money(a.maximum)} held</strong>
        <code>Request {a.requestId} · {new Date(a.createdAt).toLocaleString()}</code>
        <p>{a.state==='dead_letter'?'Needs review':a.state==='manual'?'Manual review':a.state==='checking'?'Checking receipt':'Waiting for receipt'}
          {' · '+a.checks+' checks'}{a.lastError&&' · '+a.lastError}{a.overdue&&' · Overdue'}</p>
        {owner&&a.state==='dead_letter'&&<button className="quiet" onClick={()=>run(async()=>{
          await api(path+'/attempts/'+a.id+'/retry',{})
          await reload()
        })}>Retry receipt lookup</button>}
        {owner&&<form onSubmit={submit(async f=>{
          const actual=units(f.get('amount'))
          if(!confirm('Record a final charge of '+money(actual)+' for this attempt?')) return
          await api(path+'/attempts/'+a.id+'/resolve',{actual,evidence:f.get('receipt')})
          await reload()
        })}>
          <label>Confirmed rupees<input name="amount" required type="number" min="0" max={a.maximum/10000} step="0.0001"/></label>
          <label>Provider receipt ID<input name="receipt" required maxLength={120}/></label>
          <button>Record charge</button>
        </form>}
      </div>)}
    </>}
  </div>
}

type Case={operation:string;state:string;amount:number;reason:string;order_id:string;mine:boolean;attempt:number;expires:string;
  history:{at:string;state:string;actor:string}[]}
function Refunds({org,project,path,role,run,submit}:{org:string;project:string;path:string;role:string;
  run:(task:()=>Promise<void>)=>Promise<void>;submit:Submit}){
  const [items,setItems]=useState<Case[]>([])
  const [message,setMessage]=useState('')
  const [runs,setRuns]=useState<{id:string;state:string;calls:number;cost:number}[]>([])
  async function reload(){
    setItems(await api(path))
    setRuns(await api(path.replace(/refunds$/,'runs')))
    setMessage(current=>current.startsWith('Refresh to')?'':current)
  }
  React.useEffect(()=>{void reload().catch(()=>setMessage('Refresh to load refund requests.'))},[path])
  async function tool(name:string,args:object){
    await client.updateToken(30)
    const r=await fetch('/mcp',{method:'POST',headers:{Authorization:'Bearer '+client.token,
      'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:crypto.randomUUID(),method:'tools/call',params:{name,arguments:{org,project,...args}}})})
    const msg=await r.json()
    const data=msg.result?.structuredContent
    if(!data||data.error||data.stopped&&data.stopped!=='awaiting_approval')
      throw Error(data?.error||data?.stopped||msg.error?.message||'Request unavailable')
    return data
  }
  return <div className="panel">
    <div className="bar"><h2>Refund inbox</h2><button className="quiet" onClick={()=>run(reload)}>Refresh refunds</button></div>
    <p>Sandbox only · A different owner or reviewer must approve each request.</p>
    {(role==='owner'||role==='developer')&&<form onSubmit={submit(async f=>{
      const {run}=await tool('start_run',{})
      const {id,balance}=await tool('read_order',{run})
      const amount=Math.round(Number(f.get('rupees'))*100)
      if(amount>balance) throw Error('Refundable balance is ₹'+balance/100)
      const result=await tool('request_refund',{run,order:id,amount,reason:f.get('reason')})
      setMessage('Awaiting approval · '+result.calls+' tool calls · '+result.cost+' simulation credits')
      await reload()
    })}>
      <label>Refund in rupees<input name="rupees" type="number" step="0.01" min="0.01" max="750" required defaultValue="750"/></label>
      <label>Refund reason<select name="reason"><option>damaged</option><option>duplicate</option><option>returned</option></select></label>
      <button>Request sandbox refund</button>
    </form>}
    {message&&<p>{message}</p>}
    <details><summary>Recent agent runs</summary>
      <p>Each run allows 10 calls, 12 simulation credits and two minutes. Five identical failures stop it early.</p>
      {runs.map(r=><p key={r.id}><strong>{r.state.replaceAll('_',' ')}</strong> · {r.calls} calls · {r.cost} credits<code>{r.id}</code></p>)}
    </details>
    {!items.length&&<p>No refund requests.</p>}
    {items.map(item=><div key={item.operation}>
      <h3>₹{item.amount/100} · {item.reason} · {item.state==='checking'?'Checking refund':item.state}</h3>
      {item.state==='review'&&<p role="alert">Outcome unknown. A supervisor must verify the order receipt before any new request.</p>}
      <code>Order {item.order_id}</code><code>Operation {item.operation}</code>
      <p>Attempts {item.attempt} · Approval deadline {new Date(item.expires).toLocaleString()}</p>
      {!item.mine&&item.state==='pending'&&['owner','reviewer'].includes(role)&&
        <div className="bar">{['approved','rejected'].map(decision=><button key={decision} onClick={()=>run(async()=>{
          await api(path+'/'+item.operation,{decision})
          await reload()
        })}>{decision==='approved'?'Approve refund':'Reject refund'}</button>)}</div>}
      <details><summary>Activity history</summary>
        {item.history.map((e,i)=><p key={i}>{new Date(e.at).toLocaleTimeString()} · {e.state} · {e.actor}</p>)}
      </details>
    </div>)}
  </div>
}
