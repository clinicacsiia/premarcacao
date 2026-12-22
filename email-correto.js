/* E-mail digitado errado (gmial.com, hotmail.con...): não deixa cadastrar e mostra o endereço certo.
   Só entram erros conhecidos: domínio que não está na lista passa (e-mail de empresa, faculdade etc.). Usado pelo chat (index.html) e pelo acesso rápido (acesso/). */
(function () {
  var DOMINIOS = {
    'gmail.com': 'gmial gmai gmal gamil gnail gmaill gmil gemail gimail gmaul'.split(' ').map(function (x) { return x + '.com'; }).concat(['gmail.co', 'gmail.om', 'gmail.com.br']),
    'hotmail.com': 'hotmal hotmai hotmial hotamil hotmil htomail hotmaill hotnail homail'.split(' ').map(function (x) { return x + '.com'; }).concat(['hotmail.co']),
    'outlook.com': ['outlok.com', 'outllok.com', 'outloook.com', 'outlook.co'],
    'yahoo.com': ['yaho.com', 'yahooo.com', 'yahoo.co'],
    'yahoo.com.br': ['yaho.com.br', 'yahooo.com.br'],
    'icloud.com': ['iclod.com', 'icoud.com', 'iclould.com', 'icloud.co']
  };
  // Devolve o endereço que a pessoa provavelmente quis escrever, ou '' quando não há erro conhecido.
  function sugestao(email) {
    var t = String(email || '').trim(), i = t.lastIndexOf('@');
    if (i < 1) return '';
    var local = t.slice(0, i), original = t.slice(i + 1).toLowerCase();
    var d = original.replace(/,/g, '.').replace(/\.(con|cmo|comm|vom|xom|ocm)(\.br)?$/, '.com$2').replace(/\.com\.(b|bt|rb)$/, '.com.br');
    // número colado depois do @ (fulano@660gmail.com): os números são do começo do endereço
    var n = /^(\d+)((?:gmail|hotmail|outlook|yahoo|icloud)\..+)$/.exec(d);
    if (n) { local += n[1]; d = n[2]; }
    Object.keys(DOMINIOS).forEach(function (certo) { if (DOMINIOS[certo].indexOf(d) >= 0) d = certo; });
    return d === original ? '' : local + '@' + d;
  }
  // Frase pronta para a tela; '' = pode seguir.
  window.csiEmailErro = function (email) { var s = sugestao(email); return s ? 'Confira o e-mail. Você quis dizer ' + s + '?' : ''; };
})();
