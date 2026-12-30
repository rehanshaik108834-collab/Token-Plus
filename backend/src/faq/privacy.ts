import {createHash,randomUUID} from 'node:crypto'
import type {Chat} from '@tp/contracts'

const publicQuestions=new Set([
  'What is your return policy?',
  'How do I request a refund?',
  'How long do I have to return an item?'
])

// Explicit simulator policy. Free-form input is always private, even after masking.
const restricted=/\b(?:bearer\s+\S+|(?:api[_ -]?key|password|passcode|cvv|otp)\s*(?:is\b|[:=]|\d)|(?:sk-|gsk_|AIza|tp_)[\w.-]{8,})|(?:\d[ -]?){13,19}(?!\d)/i
const identifiers=/[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:order[\s:#-]*|ord[-#])[a-z0-9-]{0,40}\d[a-z0-9-]{0,40}\b|\+?\d(?:[(). -]?\d){9,11}/gi

export type SharingScope={org:string;projectId:string;keyId:string;faqVersion:string;shareFaq:boolean}
export function prepare(chat:Chat){
  const content=chat.messages[0].content
  if(restricted.test(content)) return
  const replacements=new Map<string,string>()
  const masked=content.replace(identifiers,value=>{
    const token='[[TP_'+randomUUID()+']]'
    // Only order references may be restored, and only to this request's reader.
    replacements.set(token,/^ord/i.test(value)&&!value.includes('@')?value:value.includes('@')?'[email]':'[phone]')
    return token
  })
  if(replacements.size>32) return
  return {body:{...chat,messages:[{...chat.messages[0],content:masked}]},replacements,
    eligible:publicQuestions.has(content)&&replacements.size===0}
}

export function faqKey(scope:SharingScope,chat:Chat){
  // All virtual keys currently permit only the support alias. Isolate keys as well.
  const parts=[scope.org,scope.projectId,scope.keyId,scope.faqVersion,
    'support-policy-v1','store-knowledge-v1','mock-a-b-v1',chat.model,chat.stream,chat.messages[0].content]
  return 'tp:faq:{'+createHash('sha256').update(JSON.stringify(parts)).digest('hex')+'}'
}

// Keep just a possible token prefix when a provider splits text across events.
export function displayText(mapping:Map<string,string>){
  let tail=''
  return (text:string,final=false)=>{
    let input=tail+text
    tail=''
    if(!final&&mapping.size){
      const start=input.lastIndexOf('[')
      if(start>=0){
        const i=start>0&&input[start-1]==='['?start-1:start
        const suffix=input.slice(i)
        if([...mapping.keys()].some(k=>k.startsWith(suffix)&&k!==suffix)){
          tail=suffix
          input=input.slice(0,i)
        }
      }
    }
    return input.replace(/\[\[TP_[a-f0-9-]{36}\]\]/g,key=>mapping.get(key)??'[redacted]')
  }
}
