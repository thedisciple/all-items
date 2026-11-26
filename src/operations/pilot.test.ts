import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {expect,it} from 'vitest';
import {startPilot} from './pilot';
import type {BetaConfig} from './release';

it('opens sharing only after checking the managed backend and closes it on failed acceptance',async()=>{
  const releaseRoot=await mkdtemp(path.join(os.tmpdir(),'all-items-pilot-test-'));
  const sha='a'.repeat(40);
  const config={releaseRoot,installationId:crypto.randomUUID()} as BetaConfig;
  const current={sha,release:path.join(releaseRoot,sha),data:path.join(releaseRoot,'data'),runtime:path.join(releaseRoot,'runtime.env')};
  const calls:string[]=[];
  const step=async(name:string)=>{calls.push(name);};
  const adapter={
    assertData:()=>step('data'),validateRuntime:()=>step('runtime'),
    services:async()=>({app:'Stopped',caddy:'Stopped',binding:{release:current.release,runtime:current.runtime}}),
    startApp:()=>step('app-start'),stopApp:()=>step('app-stop'),
    startSharing:()=>step('sharing-start'),stopSharing:()=>step('sharing-stop'),
    probe:async()=>{await step('probe');throw new Error('Synthetic probe failure');},
    journal:async()=>{},
  };
  const observe=async()=>{
    await step('backend');
    const health={sha,http:200,state:'verified-response' as const};
    return {backend:health,proxy:health,external:health};
  };
  try{
    await expect(startPilot(config,current,'',adapter,observe)).rejects.toThrow('approval');
    expect(calls).toEqual([]);
    await mkdir(path.join(current.release,'.next'),{recursive:true});
    await writeFile(path.join(current.release,'.next','BUILD_ID'),'synthetic');
    await writeFile(path.join(current.release,'.all-items-release.json'),JSON.stringify({sha}));
    await expect(startPilot(config,current,config.installationId,adapter,observe)).rejects.toThrow('Synthetic probe failure');
    expect(calls).toEqual(['data','runtime','app-start','backend','sharing-start','probe','sharing-stop','app-stop']);
  }finally{
    await rm(releaseRoot,{recursive:true,force:true});
  }
});
