// Alias dedicado para consultar a lista de mercadorias cadastradas na SSW.
import cotacaoHandler from './cotacao.js';

export default async function handler(req, res) {
  req.body = { ...(req.body && typeof req.body === 'object' ? req.body : {}), action: 'mercadorias' };
  return cotacaoHandler(req, res);
}
