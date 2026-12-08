// Simula conversas no terminal, sem WhatsApp:  npm run teste
// Usa um catálogo de exemplo no lugar do sistema real.
const sis = require('./sistema');
const exemplo = [
  { nome: 'Tela Samsung Galaxy A15 Incell', preco: 89.9, categoria: 'Telas', modelo: 'A15', disponivel: true },
  { nome: 'Tela Samsung Galaxy A15 OLED', preco: 149.9, categoria: 'Telas', modelo: 'A15', disponivel: false },
  { nome: 'Bateria Motorola Moto G54', preco: 59.9, categoria: 'Baterias', modelo: 'G54', disponivel: true },
  { nome: 'Conector de carga Redmi Note 13', preco: 25, categoria: 'Conectores', modelo: 'Redmi Note 13', disponivel: true },
];
sis.ligado = () => true;
sis.carregarCatalogo = async () => exemplo.map((p) => ({ ...p, _busca: `${p.nome} ${p.modelo} ${p.categoria}`.toLowerCase() }));
sis.lancarPedido = async (d) => { console.log('   [SISTEMA] site_pedido', JSON.stringify(d)); return { ok: true }; };
sis.consultarOS = async (n, f) => (n === '1520' && f === '7112'
  ? { ok: true, numero: 1520, nome: 'Carlos', aparelho: 'Samsung A15', status: 'analise', previsao: '2026-12-10', garantia_ate: null }
  : { ok: false, motivo: 'nao_encontrada' });

const { processar } = require('./fluxo');
let t = new Date('2026-12-08T18:00:00Z').getTime();

async function conversa(titulo, chat, msgs) {
  console.log(`\n==================== ${titulo} ====================`);
  for (const m of msgs) {
    t += 1000;
    const r = await processar(chat, m, t, 'Cliente Teste – wa.me/5531999999999', '5531999999999');
    console.log(`\n👤 ${m}`);
    r.respostas.forEach((x) => console.log(`🤖 ${x.replace(/\n/g, '\n   ')}`));
    if (r.perguntarIA) console.log('🤖 [vai para a IA]');
    if (r.aviso) console.log(`📣 AVISO PARA LUCAS/JEFFERSON:\n   ${r.aviso.replace(/\n/g, '\n   ')}`);
  }
}

(async () => {
  await conversa('Busca direta + pedido', 'a', ['tem tela do A15?', '1', '3', 'Assistência do João', '2']);
  await conversa('Peça fora do catálogo', 'b', ['1', 'tela iphone 15 pro max', '1', 'pular', 'retirar']);
  await conversa('Conserto', 'c', ['oi', '3', '1520', '31975667112']);
  await conversa('Serviços', 'd', ['oi', '6']);
})();
