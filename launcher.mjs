import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
if(Number(process.versions.node.split('.')[0])<22){console.error('Quiet Margin requires Node.js 22.13 or newer (Node 24 recommended).');process.exit(1);}
await import('./build.mjs');
const {createApp,configuration}=await import('./server/index.mjs');
const config=configuration();
createApp(config).server.listen(config.port,config.host,()=>console.log('Quiet Margin is available at '+config.origin));
