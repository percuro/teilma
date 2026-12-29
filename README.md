# teilma

> **teilma**: Austrian for "let's split it".

A small, self-hosted app for sharing costs in a group: a flat, a trip, a round of friends. It keeps who paid and whose share is what, and says who pays whom to settle up.

> Status: **1.0.0-rc.1**, the last trial before 1.0.0, in the author's household. Everything on this page works and is tested. What other apps build on, the settings, the export and the data volume stay compatible until 2.0; see [Stability](docs/api.md#stability).

- **Groups.** Each has one currency. People join by invitation link with their own account, or are members without an account whom others enter things for.
- **Divided as it was.** Equally, by amounts, by percent or by shares; several people can have paid; with a category and photos of the receipt.
- **Quick to enter:** the amount and what it was for; the rest is one sentence that you open when it is different this time. A group can say how it usually divides.
- **One link for everybody:** whoever was already entered by name takes that place over. A group from Splitwise can be moved over with its CSV file.
- **Balances** per group and across all groups, settled with as few payments as possible (can be turned off per group).
- **Other currencies** at the reference rate of the European Central Bank or at your own; the rate stays with the expense.
- **Recurring expenses** are entered on their day.
- **Paying:** a GiroCode (euro), a PayPal.me link, or IBAN and amount to copy. teilma moves no money; a payment counts once somebody enters it.
- **Without a connection** groups can still be read and new expenses entered; each arrives exactly once.
- **Nothing gets lost.** Everybody in a group may change and delete; all of it is in the history, and deleted entries can be restored.
- Works on the phone as an app on the home screen, light and dark, in German and English.

Left out on purpose: a connection to a bank, reading receipts, single items of a bill, chat, statistics.

## Run it

```bash
mkdir teilma && cd teilma
curl -fsSLO https://raw.githubusercontent.com/percuro/teilma/main/compose.yaml
curl -fsSL https://raw.githubusercontent.com/percuro/teilma/main/.env.example -o .env   # set PUBLIC_URL and SECRETS_KEY
docker compose up -d
docker compose logs app   # the setup token for the first account
```

A TLS reverse proxy belongs in front: [docs/self-hosting.md](docs/self-hosting.md).

## Documentation

| | |
|---|---|
| [Self-hosting](docs/self-hosting.md) | Installation, updates, backups, accounts |
| [Configuration](docs/configuration.md) | All settings |
| [Login through your own provider](docs/oidc.md) | OpenID Connect |
| [How amounts are split and settled](docs/calculation.md) | Shares, rounding, rates, recurring expenses, who pays whom |
| [Keys for other apps](docs/api.md) | The part of the API that is stable |
| [Design notes](docs/design.md) | Decisions and why |
| [Development](docs/development.md) | Structure, tests |
| [Design language](docs/design-language.md) · [Accessibility](docs/accessibility.md) | |

## Sibling projects

[vorzimma](https://github.com/percuro/vorzimma) (the household's overview), [kochma](https://github.com/percuro/kochma) (kitchen), [pomale](https://github.com/percuro/pomale) (habits), [machma](https://github.com/percuro/machma) (chores), [fahrma](https://github.com/percuro/fahrma) (shared cars), [rennma](https://github.com/percuro/rennma) (training) and [leistma](https://github.com/percuro/leistma) (money and pension) are by the same author: hosted the same way, under the same license, and built with the same [design language](docs/design-language.md) in a different character. Each works on its own; together they show the day in vorzimma ([how to set them up](https://github.com/percuro/vorzimma/blob/main/docs/suite.md)). teilma started from the accounts of machma.

## License

[PolyForm Noncommercial 1.0.0](LICENSE) with an [addendum](LICENSE-ADDENDUM.md). Commercial use: [COMMERCIAL.md](COMMERCIAL.md).
