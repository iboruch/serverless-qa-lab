# serverless-qa-lab

Mała aplikacja serverless na AWS do przećwiczenia testowania przed rozmową w R Systems.
Wszystko w TypeScript i CDK, tak jak w ich stacku.

```
POST /orders ──► API Gateway (HTTP API, throttling 25 rps) ──► Lambda createOrder ──► SQS ──► Lambda worker ──► DynamoDB
                                                                                       │            └──► EventBridge ──► (reguła testowa) ──► SQS EventsTap
                                                                                       └─ po 3 próbach ──► DLQ ──► alarm CloudWatch
GET /orders/{id} ──► API Gateway ──► Lambda getOrder ──► DynamoDB
```

Zamiast Aurory jest DynamoDB, bo Aurora nie jest darmowa. Wzorzec testów jest ten sam.

## Testy

| Warstwa | Komenda | Co sprawdza | Potrzebuje AWS? |
|---|---|---|---|
| Unit | `npm run test:unit` | walidacja, handlery z zamockowanym AWS SDK, idempotencja, partial batch failures | nie |
| Infra | `npm run test:infra` | szablon CDK: DLQ, timeouty < 29 s, visibility timeout, throttling, alarm, brak `*` w IAM | nie |
| Integracja | `npm run test:int` | prawdziwy stack: przepływ asynchroniczny, 400/404, duplikat = 1 event, trujący komunikat trafia do DLQ | tak |
| API (Playwright) | `npm run test:e2e` | każda odpowiedź zgodna z `openapi/openapi.json`, fixture tworzy dane, `expect.poll` | tak |
| Wydajność (k6) | `npm run load -- -e BASE=<ApiUrl>` | p95/p99, błędy; `-e PROFILE=spike` pokazuje 429 | tak |

## Uruchomienie na AWS (Ty, raz)

1. Konto AWS z MFA na root. (Opcjonalnie: Billing → Budgets → mail przy 1 USD. Budżet nic nie kosztuje, to tylko alarm.)
2. Zainstaluj AWS CLI: `winget install Amazon.AWSCLI`. Potem w IAM utwórz użytkownika `lab-admin` z polityką AdministratorAccess i access key, i wpisz go przez `aws configure` (region `eu-central-1`). Najlepiej logować się przez IAM Identity Center (`aws configure sso`), ale do labu wystarczy klucz. Po rozmowie usuń klucz.
3. Raz na konto i region: `npx cdk bootstrap`
4. `npm run deploy`. Adresy trafią do `cdk-outputs.json`.
5. `npm run test:int`, `npx playwright test`, a dla k6: `winget install k6`, potem `k6 run -e BASE=<ApiUrl> k6/load.js`
6. Popatrz w konsolę: CloudWatch Logs Insights (`fields @timestamp, level, msg, orderId | sort @timestamp desc`), metryki Lambdy, DLQ, alarm.
7. **Na koniec `npm run destroy`.**

Koszt: zero. Lambda (1 mln wywołań), SQS (1 mln żądań), DynamoDB (25 RCU/WCU, tabela ma 5/10) i CloudWatch (10 alarmów) mieszczą się w darmowych limitach, które nie wygasają. HTTP API i własne eventy EventBridge kosztują 1 USD za milion, więc ~1000 żądań to 0,001 USD i na rachunku wychodzi 0,00. CDK bootstrap zostawia bucket S3 z kilkoma KB.

## O czym opowiedzieć na rozmowie

- **Idempotencja**: SQS standard dostarcza co najmniej raz, więc worker zapisuje warunkowo (`attribute_not_exists`). Duplikat nic nie robi. Pokazuje to test integracyjny „duplikat daje 1 event”.
- **Luka, którą widzę**: jeśli zapis się uda, a `PutEvents` padnie, retry trafi na duplikat i event nie wyjdzie. Rozwiązanie: wzorzec outbox (DynamoDB Streams → EventBridge Pipes).
- **`PutEvents` nie rzuca wyjątku** przy częściowej porażce: trzeba sprawdzić `FailedEntryCount`. Jest na to test jednostkowy.
- **Partial batch failures**: tylko złe wiadomości wracają do kolejki (`ReportBatchItemFailures`).
- **Visibility timeout ≥ timeout funkcji**, inaczej wiadomość wraca w trakcie przetwarzania. Sprawdza to test infra.
- **29 s w API Gateway**, dlatego POST zwraca 202 i praca idzie asynchronicznie.
- **Asynchroniczne testy** czekają przez polling z timeoutem, nie przez sleep. Eventy podsłuchuje testowa reguła EventBridge kierująca je do kolejki SQS.
- **Throttling**: spike w k6 powyżej 25 rps daje 429, nigdy 5xx.
- **CI**: `.github/workflows/ci.yml` (tylko ręcznie): szybkie testy, tymczasowy stack przez OIDC, testy, `destroy` zawsze.
