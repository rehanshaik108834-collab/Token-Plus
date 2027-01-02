import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
assert.equal(process.env.COMPOSE_PROJECT_NAME,'tp-drill10')
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim()
const networks={
  edge:['public','ingress'],gateway:['ingress','data','tools','providers'],
  db:['data','ledger'],redis:['data'],orders:['tools','ledger'],worker:['tools','data','providers'],
  'mock-a':['providers'],'mock-b':['providers']
}
const prefix='tp-drill10_'
const targets=[]
const config=JSON.parse(docker('compose','config','--format','json'))
const replicas=config.services.gateway.deploy?.replicas??1
assert.ok([1,2].includes(replicas))
const gateways=docker('compose','ps','-q','gateway').split(/\r?\n/).filter(Boolean)
assert.equal(gateways.length,replicas)
for(const [service,names] of Object.entries(networks)){
  const containers=service==='gateway'?gateways:['tp-drill10-'+service+'-1']
  for(const info of JSON.parse(docker('inspect',...containers))){
    assert.equal(info.State.Running,true)
    assert.deepEqual(Object.keys(info.NetworkSettings.Networks).sort(),names.map(n=>prefix+n).sort())
    for(const network of Object.values(info.NetworkSettings.Networks)){
      if(['db','redis','orders'].includes(service)) targets.push([network.IPAddress,{db:5432,redis:6379,orders:4110}[service]])
    }
    const ports=Object.values(info.HostConfig.PortBindings??{}).flat()
    if(service==='edge'){
      assert.equal(ports.length,2)
      for(const port of ports) assert.equal(port.HostIp,'127.0.0.1')
    }else assert.equal(ports.length,0)
    assert.ok(info.HostConfig.Memory>0)
    if(service==='gateway'){
      assert.equal(info.HostConfig.NanoCpus,2e9)
      assert.equal(info.HostConfig.Memory,384*1024*1024)
      assert.ok(info.HostConfig.ReadonlyRootfs)
    }
  }
}
for(const name of ['ingress','data','ledger','tools','providers']){
  assert.equal(docker('network','inspect','-f','{{.Internal}}',prefix+name),'true')
}
docker('compose','exec','-T','mock-a','node','--input-type=module','-e',`
  import {createConnection} from 'node:net'
  import assert from 'node:assert/strict'
  function reachable(host,port){
    return new Promise(resolve=>{
      const s=createConnection({host,port})
      const finish=ok=>{s.destroy();resolve(ok)}
      s.setTimeout(2500,()=>finish(false))
      s.once('error',()=>finish(false))
      s.once('connect',()=>finish(true))
    })
  }
  assert.ok(await reachable('gateway',4100))
  await Promise.all(${JSON.stringify(targets)}.map(async ([ip,port])=>assert.equal(await reachable(ip,port),false)))
`)
console.log('Verified network membership, internal networks, mock TCP isolation, port bindings and resource limits')
