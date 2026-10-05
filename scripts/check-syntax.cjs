const {spawnSync}=require('node:child_process');
for(const file of ['server.js','worker.js','validation.cjs','payment-policy.cjs','payment-review.cjs','auth-policy.cjs','backup-contract.cjs','public/app.js','public/auth.js','public/payments.js','public/sw.js','public/theme-init.js']){const result=spawnSync(process.execPath,['--check',file],{stdio:'inherit'});if(result.status)process.exit(result.status);}

