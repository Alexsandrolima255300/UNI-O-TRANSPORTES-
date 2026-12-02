# Integração SSW — União Transportes

A integração roda exclusivamente no backend Vercel. Nenhuma credencial SSW deve ser enviada pelo navegador, incluída no HTML ou versionada no Git.

## Variáveis de ambiente na Vercel

Cadastre no projeto de produção e nos ambientes de preview usados para homologação:

- `SSW_DOMINIO`: sigla de três caracteres fornecida pela transportadora.
- `SSW_LOGIN`: usuário de acesso ao webservice.
- `SSW_SENHA`: senha de acesso ao webservice.
- `SSW_CNPJ_PAGADOR`: CNPJ do pagador, somente números.
- `SSW_CEP_ORIGEM`: CEP de origem fixo da operação, somente números (opcional se enviado em cada cotação).
- `SSW_MERCADORIA`: código padrão de mercadoria (opcional; padrão 1).
- `SSW_COTACAO_ENDPOINT`: endpoint alternativo (opcional; padrão `https://ssw.inf.br/ws/sswCotacao/index.php`).

A documentação fornecida para este projeto não exige senha adicional do pagador. Não cadastrar nem enviar `SSW_SENHA_PAGADOR`.

## Endpoints

### POST /api/ssw/cotacao

Requer sessão autenticada e perfil ativo `user` ou `admin`.

Exemplo de corpo:

```json
{
  "cepOrigem": "38000000",
  "cepDestino": "01002000",
  "valorNF": 1500,
  "quantidade": 2,
  "peso": 12.5,
  "volume": 0.08,
  "mercadoria": 1,
  "coletar": "N",
  "entDificil": "N",
  "destContribuinte": "S"
}
```

Pelo menos um entre `peso` e `volume` deve ser maior que zero. As dimensões são opcionais e expressas em metros, conforme o WSDL.

A resposta contém `cotacao` com os campos retornados pela SSW. `erro: 0` significa cálculo sem ressalvas; `erro: 1` significa cálculo realizado com alerta; `-1` e `-2` são erros e não retornam cotação utilizável.

### POST /api/ssw/mercadorias

Consulta `getMercadoria()` e retorna a lista de códigos e descrições disponíveis para o CNPJ pagador configurado.

## Antes de ativar para os vendedores

1. Solicitar à SSW a confirmação do domínio, usuário, senha, CNPJ pagador autorizado e CEP de origem.
2. Cadastrar as variáveis de ambiente na Vercel.
3. Testar primeiro com uma cotação controlada e validar os valores com a equipe da transportadora.
4. Só então conectar o botão de cotação da interface à resposta da SSW.

A integração ainda depende de credenciais válidas e homologação com a SSW; não considerar produção validada apenas porque o código foi publicado.
