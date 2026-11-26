import path from 'node:path';
import {access} from 'node:fs/promises';
import type {BetaConfig,Deployed,ReleaseAdapter} from './release';
import {observeInstallation} from './observation';
import {plainPath} from './paths';
import {readPrivateJson} from './state';

type PilotAdapter=Pick<ReleaseAdapter,'assertData'|'validateRuntime'|'services'|'startApp'|'stopApp'|'stopSharing'|'probe'|'journal'> & {
  startSharing():Promise<void>;
};

export async function startPilot(config:BetaConfig,current:Deployed,approval:string,adapter:PilotAdapter,observe=observeInstallation){
  if(approval!==config.installationId)throw new Error('Explicit installation-specific approval required');
  if(current.release!==path.join(config.releaseRoot,current.sha))throw new Error('Unmanaged beta release refused');
  await plainPath(current.release);
  const receipt=await readPrivateJson(path.join(current.release,'.all-items-release.json'));
  if(!receipt||typeof receipt!=='object'||!('sha' in receipt)||receipt.sha!==current.sha)throw new Error('Release build receipt mismatch');
  await access(path.join(current.release,'.next','BUILD_ID'));
  await adapter.assertData(current.data);
  await adapter.validateRuntime(current.runtime,current.data);
  const services=await adapter.services();
  if(!services.binding||path.resolve(services.binding.release)!==current.release||
    !services.binding.runtime||path.resolve(services.binding.runtime)!==current.runtime){
    throw new Error('Windows service does not point to the managed release');
  }
  if(!['Running','Stopped'].includes(services.app)||!['Running','Stopped'].includes(services.caddy)){
    throw new Error('Wait for Windows service transitions to finish');
  }
  if(services.app==='Stopped'&&services.caddy==='Running'){
    throw new Error('Stop sharing before starting a stopped application');
  }
  const startingApp=services.app==='Stopped',opening=services.caddy==='Stopped';
  await adapter.journal('pilot-starting',{sha:current.sha,startingApp,opening});
  let sharingAttempted=false;
  try{
    if(startingApp)await adapter.startApp();
    const deadline=Date.now()+45_000;
    for(;;){
      const health=await observe(config,current);
      if(health.backend.sha===current.sha)break;
      if(Date.now()>=deadline)throw new Error('Backend version verification failed');
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    if(opening){sharingAttempted=true;await adapter.startSharing();}
    await adapter.probe(current);
    await adapter.journal('pilot-started',{sha:current.sha});
  }catch(error){
    let recoveryFailed=false;
    if(sharingAttempted){
      try{await adapter.stopSharing();}catch{recoveryFailed=true;}
    }
    if(startingApp||recoveryFailed){
      try{await adapter.stopApp();}catch{recoveryFailed=true;}
    }
    if(recoveryFailed){
      throw new Error('Beta start failed and service recovery could not be verified. Run status and stop-sharing.');
    }
    throw error;
  }
}
