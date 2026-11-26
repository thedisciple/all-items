import {randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {chromium} from '@playwright/test';
import sharp from 'sharp';
import {z} from 'zod';
import {messages} from '../src/i18n/messages';
import {observe} from '../src/operations/observation';
import {isolatedEnvironment} from '../src/operations/environment';
import {assertSynthetic} from '../src/operations/paths';
import {writePrivateJson} from '../src/operations/state';

const credentialSchema=z.array(z.object({username:z.string(),password:z.string()})).length(2);
let phase='validate the staged installation';

async function provision(){
  const [,data,personal,repository,id]=process.argv.slice(2);
  if(!data||process.env.ALL_ITEMS_DATA_DIR!==data)throw new Error('Staged install required');
  await assertSynthetic(data,id,personal,repository);
  const chunks:Buffer[]=[];
  let size=0;
  for await(const chunk of process.stdin){
    size+=chunk.length;
    if(size>4096)throw new Error('Oversized fixture credentials');
    chunks.push(chunk);
  }
  const users=credentialSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  const {getDatabase}=await import('../src/db/client');
  const {provisionAccount}=await import('../src/auth/core');
  const client=(await getDatabase()).$client;
  try{for(const user of users)await provisionAccount(client,user.username,user.password);}
  finally{client.close();}
}

async function main(){
  const [release,data,sha,personal,repository,id,fixture]=process.argv.slice(2);
  if(!fixture||process.env.ALL_ITEMS_DATA_DIR!==data)throw new Error('Staged install required');
  await assertSynthetic(data,id,personal,repository);
  const port=3202,origin='http://127.0.0.1:3202';
  await new Promise<void>((resolve,reject)=>{
    const listener=createServer();
    listener.once('error',reject);
    listener.listen(port,'127.0.0.1',()=>listener.close(error=>error?reject(error):resolve()));
  });
  const credentials=Array.from({length:2},()=>({
    username:'pilot-check-'+randomBytes(6).toString('hex'),
    password:randomBytes(24).toString('base64url'),
  }));
  phase='provision two synthetic accounts';
  await new Promise<void>((resolve,reject)=>{
    const processArgs=['--import','tsx','scripts/pilot-fixtures.ts','--provision',data,personal,repository,id];
    const worker=spawn(process.execPath,processArgs,{stdio:['pipe','ignore','ignore'],windowsHide:true});
    worker.once('error',reject);
    worker.once('exit',code=>code===0?resolve():reject(new Error('Fixture account worker failed')));
    worker.stdin.once('error',reject);
    worker.stdin.end(JSON.stringify(credentials));
  });

  phase='start the loopback production build';
  const child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(port)],{
    cwd:release,env:isolatedEnvironment(data,origin,sha),stdio:'ignore',windowsHide:true,
  });
  const exited=new Promise<void>(resolve=>{child.once('close',()=>resolve());});
  const stop=()=>child.kill();
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  let childFailed=false;
  child.once('error',()=>{childFailed=true;});
  try{
    const deadline=Date.now()+30_000;
    for(;;){
      if(childFailed||child.exitCode!==null||Date.now()>=deadline)throw new Error('Staged app failed readiness');
      if((await observe(origin+'/api/health')).sha===sha)break;
      await new Promise(resolve=>setTimeout(resolve,300));
    }
    phase='create synthetic items in Edge';
    const browser=await chromium.launch({channel:'msedge'});
    try{
      const users=[];
      for(const user of credentials){
        const context=await browser.newContext({baseURL:origin,locale:'en-US'});
        try{
          const page=await context.newPage();
          page.setDefaultTimeout(15_000);
          await page.goto('/login');
          await page.locator('input[name=username]').fill(user.username);
          await page.locator('input[name=password]').fill(user.password);
          await page.locator('button[type=submit]').click();
          await page.waitForURL(url=>url.origin===origin&&url.pathname==='/');
          await page.locator('.inventory-create-button').click();
          const create=page.getByRole('dialog',{name:messages.en.inventoryCreate,exact:true});
          await create.locator('input[name=name]').fill('Synthetic acceptance inventory');
          await create.getByRole('button',{name:messages.en.inventoryCreate,exact:true}).click();
          await page.waitForURL(/\/inventories\/[a-f0-9-]{36}$/);
          const inventory=new URL(page.url()).pathname.split('/').at(-1)!;
          await page.locator('.add-dialog-trigger').click();
          const add=page.getByRole('dialog',{name:messages.en.addItem,exact:true});
          const name='Synthetic acceptance item';
          await add.locator('input[name=name]').fill(name);
          const image=await sharp({create:{width:180,height:140,channels:3,background:'#667d63'}}).png().toBuffer();
          await add.locator('input[name=photo]').setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:image});
          const crop=page.getByRole('dialog',{name:messages.en.cropTitle,exact:true});
          await crop.getByRole('button',{name:messages.en.cropConfirm,exact:true}).click();
          await add.getByRole('button',{name:messages.en.saveItem,exact:true}).click();
          const item=(await page.getByRole('link',{name,exact:true}).getAttribute('href'))?.split('/').at(-1);
          const media=(await page.locator('.item-grid-row img').getAttribute('src'))?.split('?')[0]?.split('/').at(-1);
          if(!item||!media)throw new Error('Fixture media missing');
          users.push({...user,inventory,item,media});
        }finally{await context.close();}
      }
      phase='save the private fixture';
      await writePrivateJson(fixture,{users});
    }finally{await browser.close();}
  }finally{
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await exited;
    process.off('SIGINT',stop);process.off('SIGTERM',stop);
  }
}

const work=process.argv[2]==='--provision'?provision():main();
work.catch(()=>{console.error('Synthetic pilot could not '+phase+'.');process.exitCode=1;});
