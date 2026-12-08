// ============================================================
//  CONFIGURAÇÃO DO ROBÔ ZAPCELL
//  Informações tiradas do site https://zapcell.netlify.app/
//  Edite aqui à vontade — o robô usa tudo deste arquivo.
// ============================================================

module.exports = {
  // Nome com que o robô se apresenta aos clientes
  atendente: 'Jefferson',

  // Equipe que recebe os avisos no WhatsApp (número como aparece no WhatsApp)
  equipe: [
    { nome: 'Lucas', funcao: 'vendedor e técnico', numero: '553183939324' },
    { nome: 'Jefferson', funcao: 'equipe', numero: '553195407700' },
  ],

  loja: {
    nome: 'ZapCell',
    slogan: 'Peças para celular. Para o seu negócio.',
    descricao: 'Distribuidora de peças para celular em Contagem/MG, com loja física e pedidos pelo WhatsApp.',
    whatsapp: '(31) 98111-6688', // número do robô (mesmo da loja),
    email: 'comercial@zapcell.com.br',
    site: 'www.zapcell.com.br',
    endereco: 'R. Manoel Teixeira de Camargos, 514 – Bairro da Glória, Contagem/MG – CEP 32340-040',
    mapa: 'https://maps.google.com/?q=R.+Manoel+Teixeira+de+Camargos,+514,+Contagem+MG',
    acompanharConserto: 'https://zapcell.netlify.app/',
  },

  // Horário de atendimento (fuso de Brasília)
  horario: {
    texto: '09h às 18h',
    abre: 9,   // hora que abre
    fecha: 18, // hora que fecha
    // Dias que abre: 0=domingo, 1=segunda ... 6=sábado
    // ⚠️ O site não informa os dias. Confirme com a loja e ajuste aqui.
    dias: [1, 2, 3, 4, 5, 6],
  },

  categorias: [
    { emoji: '📱', nome: 'Telas e displays', detalhe: 'Incell, OLED e Super AMOLED — Samsung, Motorola, Xiaomi e Realme' },
    { emoji: '🔋', nome: 'Baterias', detalhe: 'Samsung, Motorola e Xiaomi — com selo Anatel' },
    { emoji: '🔌', nome: 'Conectores', detalhe: 'Placas de carga' },
    { emoji: '📷', nome: 'Câmeras', detalhe: 'Lentes de câmera — do Galaxy A16 ao iPhone 17 Pro Max' },
    { emoji: '🛠️', nome: 'Ferramentas', detalhe: 'Multímetro, chaves de precisão, manta antiestática — tudo para a bancada' },
  ],

  entrega: ['Retirar na loja', 'Receber por envio'],

  avisoPreco: 'Preços e estoque são confirmados no atendimento. Modelo que não aparece no site é peça sob consulta.',

  // Integração com o sistema da loja (catálogo, OS e pedidos)
  sistema: {
    mostrarPreco: true, // false = o robô não mostra preço, só "disponível / sob consulta"
  },

  // Serviços da assistência técnica (copiados do sistema em 08/12/2026)
  servicos: [
    { nome: 'Troca de Tela', preco: 120, garantia: 90 },
    { nome: 'Troca de bateria', preco: 250, garantia: 90 },
    { nome: 'Reparo de Placa', preco: 200, garantia: 90 },
    { nome: 'Troca Tampa Traseira', preco: 320, garantia: 90 },
    { nome: 'Aplicação Película', preco: 30, garantia: 90 },
  ],

  // Depois que um atendente humano responde numa conversa,
  // o robô fica calado nela por este tempo (minutos).
  pausaAtendenteMin: 60, // 1 hora
};
