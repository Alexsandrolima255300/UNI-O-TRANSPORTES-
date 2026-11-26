# Integração de cotação SSW — União Transportes

## Estado atual

A rota server-side exige sessão válida de usuário ativo da União (JWT do Supabase) e está preparada em `/api/ssw/cotacao` (POST). Ela ainda não substitui o cálculo atual do formulário. A ativação no formulário deve ocorrer somente depois de configurar as credenciais e validar uma cotação real de teste com a SSW.

## Variáveis de ambiente da Vercel

Configure no projeto de produção e nos ambientes de Preview/Development conforme necessário:

| Variável | Obrigatória | Descrição |
|---|---:|---|
| `SSW_DOMINIO` | Sim | Domínio de três letras da União no SSW |
| `SSW_LOGIN` | Sim | Login de usuário SSW autorizado para o webservice |
| `SSW_SENHA` | Sim | Senha desse usuário SSW |
| `SSW_CNPJ_PAGADOR` | Sim | CNPJ pagador cadastrado para cotação |
| `SSW_SENHA_PAGADOR` | Sim | Senha do pagador cadastrada na opção 383 |
| `SSW_MERCADORIA` | Não | Código de mercadoria informado pela transportadora; padrão 1 |
| `SSW_COTACAO_ENDPOINT` | Não | Endpoint SOAP; padrão oficial da documentação |

**Segurança:** nunca adicionar esses valores ao GitHub, ao HTML, ao JavaScript do navegador ou ao Supabase público. Inserir apenas em Vercel → Settings → Environment Variables. Se uma senha já foi enviada em conversa ou canal não seguro, troque-a antes de ativar.

## Corpo esperado pelo endpoint

```json
{
  "cepOrigem": "38000000",
  "cepDestino": "30130000",
  "valorNF": 1500.00,
  "quantidade": 2,
  "peso": 35.5,
  "volume": 0.1200,
  "cnpjRemetente": "00000000000000",
  "cnpjDestinatario": "00000000000000",
  "coletar": false,
  "entDificil": false,
  "destContribuinte": false
}
```

O CNPJ do pagador e as credenciais SSW são carregados apenas do servidor. O campo `volume` deve ser o volume total em m³ (não peso cubado).

## Resposta normalizada

A API devolve `provider: "SSW"`, `status: "success" | "warning"` e os campos recebidos do XML: `totalFrete`, `fretePeso`, `freteValor`, `despacho`, `pedagio`, `cat`, `gris`, `prazo`, `diasUteis`, `dataPrevisao`, impostos e demais adicionais.

- `erro = 0`: cálculo concluído sem ressalvas.
- `erro = 1`: cálculo concluído com alerta; exibir a mensagem da SSW junto do preço.
- `erro = -1`: dados impedem o cálculo; não exibir preço.
- `erro = -2`: falha de login, domínio ou erro interno; não exibir preço.

## Antes de ativar no formulário

1. Confirmar com a União o CEP exato da unidade de origem.
2. Confirmar CNPJ pagador e senha da opção 383.
3. Confirmar com a SSW o usuário habilitado para o serviço de cotação e o código de mercadoria.
4. Configurar as variáveis acima na Vercel.
5. Testar com dados autorizados e comparar o detalhamento com a tela 110 do SSW.
6. Só então conectar o botão Calcular à rota e ajustar o painel de resultado para mostrar todos os componentes retornados.

Até a validação, o cálculo atual da União permanece intacto e não deve ser misturado com valores parciais da SSW.
