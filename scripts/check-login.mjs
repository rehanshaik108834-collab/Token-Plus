// Run against the loopback-only test realm. Never use personal credentials here.
import {chromium} from 'playwright'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'

const realm=JSON.parse(readFileSync(new URL('../backend/local/token-plus-realm.json',import.meta.url),'utf8'))
const consoleUrl='http://127.0.0.1:4210/console'
for(let i=0;i<90;i++){
  // Keep Node alive while Docker accepts the connection before Keycloak is ready.
  const controller=new AbortController()
  const timer=setTimeout(()=>controller.abort(),2000)
  const ready=await fetch('http://127.0.0.1:4280/realms/token-plus/.well-known/openid-configuration',
    {signal:controller.signal}).then(r=>r.ok).catch(()=>false).finally(()=>clearTimeout(timer))
  if(ready) break
  if(i===89) throw Error('Local identity provider did not become ready')
  await new Promise(resolve=>setTimeout(resolve,1500))
}
const browser=await chromium.launch({channel:'chrome',headless:true})
let organization
const name='oidc-test-'+randomUUID()
async function login(user){
  const account=realm.users.find(u=>u.username===user)
  const page=await browser.newPage()
  page.setDefaultTimeout(20000)
  page.on('pageerror',e=>console.log('Page error',e.name,e.message.slice(0,100)))
  page.on('response',r=>{
    if(r.status()>=400) console.log(r.status(),new URL(r.url()).pathname)
  })
  await page.goto(consoleUrl)
  await page.getByText('Sign in with Keycloak',{exact:false}).click()
  await page.locator('#username').waitFor()
  const auth=new URL(page.url())
  assert.equal(auth.origin,'http://127.0.0.1:4280')
  assert.equal(auth.searchParams.get('code_challenge_method'),'S256')
  assert.equal(auth.searchParams.get('response_type'),'code')
  await page.locator('#username').fill(user)
  await page.locator('#password').fill(account.credentials[0].value)
  await page.locator('#kc-login').click()
  await page.getByTestId('subject').or(page.getByRole('alert')).first().waitFor()
  const alert=page.getByRole('alert')
  if(await alert.count()) throw Error((await alert.first().innerText()).slice(0,150))
  assert.equal(await page.getByTestId('subject').textContent(),account.id)
  assert.equal(page.url(),consoleUrl)
  console.log('Signed in',user)
  return page
}
async function signOut(page){
  await page.getByText('Sign out',{exact:true}).click()
  await page.getByText('Sign in with Keycloak',{exact:false}).click()
  await page.locator('#username').waitFor()
}
try {
  const lab=await browser.newPage()
  await lab.goto(new URL('/support',consoleUrl).href)
  for(const result of ['New public answer','Cached answer']){
    await lab.getByText('Ask question →').click()
    await lab.getByText(result,{exact:true}).waitFor()
    await lab.getByText('Complete',{exact:true}).waitFor()
    assert.match(await lab.locator('article').innerText(),/30 days/)
  }
  await lab.getByLabel('Your question').fill('Track order #1234')
  await lab.getByText('Ask question →').click()
  await lab.getByText('Private request',{exact:true}).waitFor()
  await lab.getByText('Stop response').click()
  await lab.getByText('Stopped',{exact:true}).waitFor()
  await lab.close()
  console.log('FAQ lab stream, cache replay, private request and cancellation passed')
  const owner=await login('owner')
  const dev=await login('developer')
  await owner.getByLabel('New organization').fill(name)
  await owner.getByText('Create organization',{exact:true}).click()
  await owner.getByRole('heading',{name,exact:true}).waitFor()
  organization=await owner.getByTestId('org').innerText()
  assert.match(organization,/^[a-f0-9-]{36}$/)
  await owner.getByLabel('New project').fill('Support')
  await owner.getByText('Create project',{exact:true}).click()
  await owner.getByText('Issue key',{exact:true}).waitFor()
  await owner.getByText('Disable sharing',{exact:true}).click()
  await owner.getByText('Enable sharing',{exact:true}).click()
  await owner.getByText('Disable sharing',{exact:true}).waitFor()
  await owner.getByText('Issue Nutrivo key',{exact:true}).click()
  await owner.getByTestId('secret').waitFor()
  const mealKey=await owner.getByTestId('secret').innerText()
  const preview=await fetch(new URL('/v1/meals/drafts',consoleUrl),{method:'POST',
    headers:{authorization:'Bearer '+mealKey,'content-type':'application/json'},
    body:JSON.stringify({description:'two idlis and some sambar'})})
  assert.equal(preview.status,200)
  assert.deepEqual((await preview.json()).questions,['How much sambar?'])
  await owner.getByText('Hide key',{exact:true}).click()
  await owner.getByLabel('New cap in rupees').fill('11')
  await owner.getByText('Update cap',{exact:true}).click()
  await owner.locator('[data-testid=budget-cap]',{hasText:'₹11'}).waitFor()
  await owner.getByLabel('Request or trace ID').fill(preview.headers.get('x-trace-id'))
  await owner.getByText('Find',{exact:true}).click()
  await owner.getByText('meals · complete').first().click()
  await owner.getByText('Request '+preview.headers.get('x-request-id'),{exact:true}).waitFor()
  const subject=await dev.getByTestId('subject').innerText()
  await owner.getByLabel('Recipient account ID').fill(subject)
  await owner.getByText('Create invitation',{exact:true}).click()
  const invite=await owner.getByTestId('invite').innerText()
  await dev.getByLabel('Organization ID',{exact:true}).fill(organization)
  await dev.getByLabel('Invitation token').fill(invite)
  await dev.getByText('Accept invitation',{exact:true}).click()
  await dev.getByText('No projects available.').waitFor()
  assert.equal(await dev.getByText('Create project').count(),0)
  await owner.getByLabel('Developer account ID').fill(subject)
  await owner.getByText('Update access',{exact:true}).click()
  await owner.getByText('Project access updated.').waitFor()
  await dev.getByText('Refresh projects').click()
  await dev.getByText('Issue key',{exact:true}).waitFor()
  await signOut(dev)
  const again=await login('developer')
  await again.getByRole('heading',{name,exact:true}).waitFor()
  await again.getByText('Issue key',{exact:true}).click()
  await again.getByTestId('secret').waitFor()
  assert.equal(await again.getByText('Update cap').count(),0)
  const key=await again.getByTestId('secret').innerText()
  const chat=()=>fetch(new URL('/v1/chat/completions',consoleUrl),{
    method:'POST',headers:{authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:'Return policy?'}]})})
  await again.getByText('Request sandbox refund').click()
  await again.getByText('₹750 · damaged · pending').waitFor()
  await owner.getByText('Refresh refunds').click()
  await owner.getByText('Approve refund').waitFor()
  execFileSync('docker',['compose','stop','worker'])
  try{
    await owner.getByText('Approve refund').click()
    await owner.getByText('₹750 · damaged · approved').waitFor()
    const answer=await chat()
    assert.equal(answer.status,200)
    assert.match(await answer.text(),/\[DONE\]/)
    await owner.getByText('Refresh refunds').click()
    await owner.getByText('₹750 · damaged · approved').waitFor()
  }finally{execFileSync('docker',['compose','start','worker'])}
  for(let i=0;i<20;i++){
    await owner.getByText('Refresh refunds').click()
    await owner.waitForTimeout(500)
    if(await owner.getByText('₹750 · damaged · paid').count()) break
  }
  await owner.getByText('₹750 · damaged · paid').waitFor()
  console.log('Sandbox refund approved offline, chat streamed, worker resumed and paid INR 750')
  assert.equal((await chat()).status,402)
  for(let i=0;i<15;i++){
    await owner.getByText('Refresh budget').click()
    await new Promise(resolve=>setTimeout(resolve,250))
    if(await owner.getByTestId('budget-spent').innerText()==='₹6') break
  }
  assert.equal(await owner.getByTestId('budget-available').innerText(),'₹5')
  assert.equal(await owner.getByTestId('budget-held').innerText(),'₹0')
  console.log('Browser cap INR 11, meal and chat settled INR 6, next attempt denied')
  // A synthetic backup hold with three exhausted receipt checks.
  execFileSync('docker',['compose','exec','-T','db','psql','-U','demo','-d','tokenplus','-v','ON_ERROR_STOP=1','-c',
    `WITH held AS (UPDATE budgets SET held=held+50000 WHERE org_id='${organization}' RETURNING org_id,project)
     INSERT INTO attempts(org_id,project,id,request_id,provider,rate_version,maximum,review_after,checks,check_error)
     SELECT org_id,project,gen_random_uuid(),gen_random_uuid(),'mock-b','sim-inr-v1',50000,
       now()-interval '6 minutes',3,'missing' FROM held`])
  for(const page of [owner,again]){
    await page.getByText('Refresh budget').click()
    await page.getByText(/Needs review.*Overdue/).waitFor()
  }
  assert.equal(await again.getByText('Retry receipt lookup').count(),0)
  assert.equal(await again.getByText('Record charge').count(),0)
  const queued=owner.waitForResponse(r=>r.url().endsWith('/retry')&&r.status()===200)
  await owner.getByText('Retry receipt lookup').click()
  await queued
  await owner.getByText(/Waiting for receipt|Checking receipt/).waitFor()
  await owner.getByLabel('Confirmed rupees').fill('0')
  await owner.getByLabel('Provider receipt ID').fill('zero-receipt-test')
  owner.once('dialog',dialog=>dialog.accept())
  await owner.getByText('Record charge').click()
  await owner.getByText('Missing usage reports').waitFor({state:'hidden'})
  console.log('Developer saw the overdue hold. Owner requeued it and recorded confirmed zero usage.')
  assert.equal(await again.getByText('Provider credentials').count(),0)
  await owner.getByLabel('Developer account ID').fill(subject)
  await owner.getByLabel('Permission').selectOption('remove')
  const removed=owner.waitForResponse(r=>r.url().endsWith('/developers')&&r.status()===200)
  await owner.getByText('Update access',{exact:true}).click()
  await removed
  await again.getByText('Refresh projects').click()
  await again.getByText('No projects available.').waitFor()
  assert.equal(await again.getByTestId('secret').count(),0)
  await owner.getByLabel('groq · Empty').fill('synthetic-browser-key')
  await owner.getByText('Save groq',{exact:true}).click()
  await owner.getByLabel('groq · Stored').waitFor()
  await signOut(owner)
  await signOut(again)
  console.log('Invitation, assignment, key issuance, owner credential storage and logout passed')
} finally {
  await browser.close()
  if(organization && /^[a-f0-9-]{36}$/.test(organization)){
    execFileSync('docker',['compose','exec','-T','db','psql','-U','demo','-d','tokenplus','-v','ON_ERROR_STOP=1','-c',
      "DELETE FROM store.receipts WHERE order_id IN (SELECT id FROM store.orders WHERE org='"+organization+"'); DELETE FROM store.orders WHERE org='"+organization+"'; DELETE FROM organizations WHERE org_id='"+organization+"' AND name='"+name+"'"])
  }
}
