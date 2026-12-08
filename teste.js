// Simula conversas no terminal, sem precisar do WhatsApp:  npm run teste
const { processar } = require('./fluxo');

// Terça-feira 15h (horário de Brasília) = loja aberta
const agora = new Date('2026-12-08T18:00:00Z').getTime();
let t = agora;

function conversa(titulo, chat, msgs) {
  console.log(`\n==================== ${titulo} ====================`);
  for (const m of msgs) {
    t += 1000;
    const r = processar(chat, m, t, 'Cliente Teste – wa.me/5531999999999');
    console.log(`\n👤 ${m}`);
    r.respostas.forEach((x) => console.log(`🤖 ${x.replace(/\n/g, '\n   ')}`));
    if (r.perguntarIA) console.log('🤖 [vai para a IA / "não entendi"]');
    if (r.aviso) console.log(`📣 AVISO PARA A LOJA:\n   ${r.aviso.replace(/\n/g, '\n   ')}`);
  }
}

conversa('Pedido pelo menu', 'a', ['Oi', '2', 'Tela', 'Galaxy A15', '3 unidades', 'Assistência do João', '2']);
conversa('Pergunta direta', 'b', ['tem bateria do moto g54?', 'Moto G54', '1', 'pular', 'retirar']);
conversa('Conserto', 'c', ['boa tarde', '3', 'OS 1520', '31 97566-7112']);
conversa('Endereço / atendente', 'd', ['onde fica a loja?', '5', 'alô?', 'menu']);
t = new Date('2026-12-07T01:00:00Z').getTime(); // domingo 22h em Brasília
conversa('Fora do horário (domingo 22h)', 'e', ['Olá']);
