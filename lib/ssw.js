const DEFAULT_ENDPOINT = 'https://ssw.inf.br/ws/sswCotacao/index.php';
const NAMESPACE = 'urn:sswinfbr.sswCotacao';

export function digits(value) {
  return String(value ?? '').replace(/\\D/g, '');
}

export function xmlEscape(value) {
  return String(value ?? '').replace(/[<>&'"]/g, char => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;'
  })[char]);
}

export function decodeXml(value) {
  return String(value ?? '')
    .replace(/<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

export function readTag(xml, tag) {
  const safe = tag.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&');
  const match = String(xml ?? '').match(new RegExp(
    '<(?:[\\w.-]+:)?' + safe + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?' + safe + '\\s*>',
    'i'
  ));
  return match ? decodeXml(match[1].trim()) : '';
}

export function parseReturnedXml(raw) {
  let inner = readTag(raw, 'return') || readTag(raw, 'cotarReturn') || readTag(raw, 'getMercadoriaReturn') || '';
  if (!inner) inner = String(raw ?? '');
  inner = decodeXml(inner).trim();
  // Algumas respostas já chegam como XML interno e outras vêm escapadas duas vezes.
  if (!/<\\w[\\w:.-]*(?:\\s|>)/.test(inner)) inner = decodeXml(inner);
  return inner;
}

export function getConfig() {
  const required = ['SSW_DOMINIO', 'SSW_LOGIN', 'SSW_SENHA', 'SSW_CNPJ_PAGADOR'];
  const missing = required.filter(key => !process.env[key]);
  if (missing.length) {
    const error = new Error('Integração SSW ainda não configurada no servidor.');
    error.status = 503;
    error.code = 'SSW_NOT_CONFIGURED';
    error.missing = missing.map(key => key.replace(/^SSW_/, ''));
    throw error;
  }
  if (!/^[A-Za-z0-9]{3}$/.test(process.env.SSW_DOMINIO)) {
    const error = new Error('SSW_DOMINIO precisa conter a sigla de três caracteres da transportadora.');
    error.status = 503; error.code = 'SSW_CONFIG_INVALID'; throw error;
  }
  const cnpjPagador = digits(process.env.SSW_CNPJ_PAGADOR);
  if (!/^\\d{14}$/.test(cnpjPagador)) {
    const error = new Error('SSW_CNPJ_PAGADOR precisa conter 14 números.');
    error.status = 503; error.code = 'SSW_CONFIG_INVALID'; throw error;
  }
  return { dominio: process.env.SSW_DOMINIO, login: process.env.SSW_LOGIN, senha: process.env.SSW_SENHA, cnpjPagador };
}

export async function callSsw(method, params) {
  const config = getConfig();
  const endpoint = process.env.SSW_COTACAO_ENDPOINT || DEFAULT_ENDPOINT;
  const body = Object.entries({ ...config, ...params })
    .map(([key, value]) => '<' + key + '>' + xmlEscape(value) + '</' + key + '>')
    .join('');
  const envelope = '<?xml version="1.0" encoding="UTF-8"?>' +
    '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">' +
    '<soap:Body><' + method + ' xmlns="' + NAMESPACE + '">' + body +
    '</' + method + '></soap:Body></soap:Envelope>';

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        Accept: 'text/xml, application/xml',
        SOAPAction: NAMESPACE + '#' + method
      },
      body: envelope,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timeout);
  }

  const raw = await response.text();
  if (!response.ok) {
    const error = new Error('O serviço SSW está indisponível no momento.');
    error.status = 502; error.code = 'SSW_HTTP_ERROR'; throw error;
  }
  if (/<(?:\\w+:)?Fault\\b/i.test(raw)) {
    const fault = readTag(raw, 'faultstring') || readTag(raw, 'Text') || 'Falha SOAP retornada pela SSW.';
    const error = new Error(fault);
    error.status = 502; error.code = 'SSW_SOAP_FAULT'; throw error;
  }
  return parseReturnedXml(raw);
}

export function parseCotacao(xml) {
  const get = tag => readTag(xml, tag);
  const erroRaw = get('erro');
  const erro = Number(erroRaw);
  const mensagem = get('mensagem');
  if (erroRaw === '' || !Number.isInteger(erro) || ![-2, -1, 0, 1].includes(erro)) {
    const error = new Error('A SSW respondeu em formato inesperado. Não foi possível interpretar a cotação.');
    error.status = 502; error.code = 'SSW_INVALID_RESPONSE'; throw error;
  }
  const fields = [
    'pesoCalculo','prazo','totalFrete','fretePeso','freteValor','despacho','cat','itr','gris',
    'pedagio','tas','adiclocal','suframa','devcannf','reembolso','outros','coleta','entrega',
    'adicFrete','trt','impostos','tabCalculo','tar','pos','tdc','entGeral','agenda','paletiz',
    'separa','capataz','veicDedic','CO2','RDC','seguroFluvial','redespFluvial','dataPrevisao','diasUteis'
  ];
  const result = { erro, mensagem };
  for (const field of fields) {
    const value = get(field);
    if (value !== '') result[field] = ['tabCalculo','dataPrevisao'].includes(field)
      ? value : (Number.isFinite(Number(value)) ? Number(value) : value);
  }
  if (erro < 0) {
    const error = new Error(mensagem || 'A SSW não conseguiu calcular este frete.');
    error.status = 422; error.code = 'SSW_CALCULATION_ERROR'; error.sswCode = erro; throw error;
  }
  return result;
}

export function parseMercadorias(xml) {
  const matches = [...String(xml ?? '').matchAll(/<mercadoria(?:\\s[^>]*)?>([\\s\\S]*?)<\\/mercadoria>/gi)];
  return matches.map(match => ({
    codigo: Number(readTag(match[1], 'codigo')),
    descricao: readTag(match[1], 'descricao')
  })).filter(item => Number.isInteger(item.codigo) && item.descricao);
}
