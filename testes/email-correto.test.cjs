// E-mail digitado errado: os erros conhecidos são barrados com a sugestão certa; endereços verdadeiros passam.
const fs = require('fs'), vm = require('vm'), assert = require('node:assert/strict');
const w = {}; vm.runInNewContext(fs.readFileSync(__dirname + '/../email-correto.js', 'utf8'), { window: w });
const errados = { 'ana@gnail.com': 'ana@gmail.com', 'ana@GMIAL.COM': 'ana@gmail.com', 'ana@gmail.com.br': 'ana@gmail.com', 'ana@gnail.con': 'ana@gmail.com', 'ana@icloud.con': 'ana@icloud.com',
  'ana@660gmail.com': 'ana660@gmail.com', 'ana@hotmal.com': 'ana@hotmail.com', 'ana@hotmail,com': 'ana@hotmail.com', 'ana@yahoo.con.br': 'ana@yahoo.com.br', 'ana@empresa.com.b': 'ana@empresa.com.br' };
for (const [de, para] of Object.entries(errados)) assert.equal(w.csiEmailErro(de), `Confira o e-mail. Você quis dizer ${para}?`, de);
for (const ok of ['ana@gmail.com', 'ana@hotmail.com', 'ana@hotmail.com.br', 'ana@outlook.com.br', 'ana@yahoo.com.br', 'ana@ymail.com', 'ana@mail.com', 'ana@live.com', 'ana@ufba.br', 'ana@empresa.co', ''])
  assert.equal(w.csiEmailErro(ok), '', ok);
console.log('email-correto: ok');
