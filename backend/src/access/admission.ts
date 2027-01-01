export type Limits={active:number;waiting:number;tenantActive:number;tenantWaiting:number}
type Permit={release:()=>void;queued:boolean}
type Refusal='full'|'tenant'|'timeout'|'cancelled'
type Result=Permit|Refusal
type Waiter={finish:(result:Result)=>void;until:number;signal:AbortSignal}

// One instance per gateway and stage. Map insertion order is the rotation
// order. A tenant with all its slots occupied cannot block other tenants.
export class AdmissionQueue {
  private readonly active=new Map<string,number>()
  private readonly lines=new Map<string,Set<Waiter>>()
  private running=0
  private waiting=0
  constructor(private readonly limits:Readonly<Limits>){
    for(const value of Object.values(limits)){
      if(!Number.isSafeInteger(value)||value<1) throw Error('Invalid admission limit')
    }
  }
  get size(){return {active:this.running,waiting:this.waiting,lines:this.lines.size}}
  private available(tenant:string){
    return this.running<this.limits.active&&(this.active.get(tenant)??0)<this.limits.tenantActive
  }
  private grant(tenant:string,queued:boolean):Permit{
    this.running++
    this.active.set(tenant,(this.active.get(tenant)??0)+1)
    let released=false
    return {queued,release:()=>{
      if(released) return
      released=true
      this.running--
      const remaining=this.active.get(tenant)!-1
      if(remaining) this.active.set(tenant,remaining)
      else this.active.delete(tenant)
      this.drain()
    }}
  }
  private drain(){
    for(const [tenant,line] of this.lines){
      if(this.running>=this.limits.active) return
      if(!this.available(tenant)) continue
      const next=line.values().next().value!
      // Rotate this tenant to the back after one turn.
      this.lines.delete(tenant)
      this.lines.set(tenant,line)
      if(next.signal.aborted) next.finish('cancelled')
      else if(Date.now()>=next.until) next.finish('timeout')
      else next.finish(this.grant(tenant,true))
    }
  }
  async enter(tenant:string,until:number,signal:AbortSignal):Promise<Result>{
    if(signal.aborted) return 'cancelled'
    const delay=until-Date.now()
    if(delay<=0) return 'timeout'
    if(this.available(tenant)) return this.grant(tenant,false)
    const line=this.lines.get(tenant)??new Set<Waiter>()
    if(this.waiting>=this.limits.waiting) return 'full'
    if(line.size>=this.limits.tenantWaiting) return 'tenant'
    return new Promise<Result>(resolve=>{
      const finish=(result:Result)=>{
        if(!line.delete(waiter)) return
        this.waiting--
        if(!line.size) this.lines.delete(tenant)
        clearTimeout(timer)
        signal.removeEventListener('abort',cancel)
        resolve(result)
      }
      const cancel=()=>finish('cancelled')
      const waiter={finish,until,signal}
      const timer=setTimeout(()=>finish('timeout'),delay)
      signal.addEventListener('abort',cancel,{once:true})
      this.lines.set(tenant,line)
      line.add(waiter)
      this.waiting++
    })
  }
}

// Only a scheduling hint. Every request must still authenticate in PostgreSQL.
// A miss shares one line with all other unknown keys, irrespective of the
// organization or project claimed by the caller.
export class VerificationLanes {
  private readonly recent=new Map<string,{org:string;until:number}>()
  constructor(private readonly capacity=4096,private readonly ttlMs=60000){}
  lane(fingerprint:string){
    const hint=this.recent.get(fingerprint)
    if(hint&&hint.until>Date.now()) return hint.org
    this.recent.delete(fingerprint)
    return 'anonymous'
  }
  remember(fingerprint:string,org:string){
    this.recent.delete(fingerprint)
    if(this.recent.size>=this.capacity) this.recent.delete(this.recent.keys().next().value!)
    this.recent.set(fingerprint,{org,until:Date.now()+this.ttlMs})
  }
  forget(fingerprint:string){this.recent.delete(fingerprint)}
}

// Keep aggregate verification capacity proportional when dividing one DB
// connection budget across replicas. Six is the existing upper bound.
export function poolCapacity(raw?:string){
  if(raw===undefined) return 10
  if(!/^(?:[5-9]|1[0-9]|20)$/.test(raw)) throw Error('GATEWAY_DB_POOL_MAX must be an integer from 5 to 20')
  return Number(raw)
}

export function admission(connections=10){
  const checks=Math.min(6,Math.floor(connections*0.6))
  return {
    keys:new AdmissionQueue({active:checks,waiting:120,tenantActive:checks,tenantWaiting:120}),
    requests:new AdmissionQueue({active:64,waiting:64,tenantActive:32,tenantWaiting:16}),
    waitMs:2000
  }
}
