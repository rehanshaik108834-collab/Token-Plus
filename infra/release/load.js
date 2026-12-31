import http from 'k6/http'
import {check,sleep} from 'k6'
export const options={vus:5,duration:'60s',thresholds:{checks:['rate==1'],http_req_failed:['rate==0']}}
let key
export default function(){
  if(!key){
    const demo=http.post('http://gateway:4100/v1/demo')
    if(!check(demo,{'demo created':r=>r.status===200})) return
    key=demo.json('key')
  }
  const r=http.post('http://gateway:4100/v1/chat/completions',
    JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:'What is your return policy?'}]}),
    {headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'}})
  check(r,{'complete stream':x=>x.status===200&&x.body.includes('[DONE]')})
  sleep(1.2)
}
