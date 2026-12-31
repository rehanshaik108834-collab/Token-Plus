import {z} from 'zod'
import type {RequestHandler} from 'express'
import {Denied,type Access} from './access/routes.ts'
import {prepare} from './faq/privacy.ts'
import {dispatch} from './faq/dispatch.ts'

const input=z.strictObject({description:z.string().trim().min(1).max(400)})
const draft=z.array(z.strictObject({
  name:z.string().min(1).max(60).regex(/^[\p{L}][\p{L}\p{M} '-]*$/u),
  portion:z.string().regex(/^\d{1,4}(?:\.\d{1,2})?(?: (?:small|medium|large))?(?: (?:cups?|bowls?|slices?|pieces?|plates?|g|grams?|ml|tbsp|tsp|glass|glasses|servings?))?$/).refine(p=>parseFloat(p)>0).nullable()
})).min(1).max(12)

export function meals(access:Access,providers:[string,string],deadlineMs:number):RequestHandler{
  return async(req,res)=>{
    const scope=res.locals.scope
    if(!scope||scope.purpose!=='meals'||scope.demo) throw new Denied(403,'key_scope_denied')
    const parsed=input.safeParse(req.body)
    if(!parsed.success) throw new Denied(400,'invalid_description')
    const content=parsed.data.description
    const safe=prepare({model:'support',stream:true,messages:[{role:'user',content}]})
    if(!safe||safe.replacements.size) throw new Denied(400,'restricted_input')
    const id=res.get('X-Request-ID')!
    const end=res.locals.deadline??Date.now()+deadlineMs
    const permit=await access.allowChat(scope,id,content,deadlineMs,false,128).catch(()=>{
      throw new Denied(503,'traffic_check_unavailable')
    })
    if(typeof permit==='string') throw new Denied(429,'project_'+permit+'_limit')
    const controller=new AbortController()
    res.once('close',()=>controller.abort())
    if(res.destroyed) controller.abort()
    let text='',done=false
    try{
      await dispatch({step:res.locals.step,access,providers,scope,id,end,deadlineMs,body:{...safe.body,model:'meal-draft'},
        replacements:safe.replacements},controller.signal,async frame=>{
        if(frame==='data: [DONE]\n\n') done=true
        else text+=JSON.parse(String(frame).slice(6)).text
      })
      let raw:unknown
      try{raw=JSON.parse(text)}catch{throw new Denied(502,'invalid_draft')}
      const result=draft.safeParse(raw)
      if(!done||!result.success) throw new Denied(422,'unrecognized_meal')
      const foods=result.data
      res.set('X-FAQ-Cache','bypass').json({foods,questions:foods.flatMap(f=>f.portion?[]:['How much '+f.name+'?'])})
    }finally{await permit.release().catch(()=>{})}
  }
}
