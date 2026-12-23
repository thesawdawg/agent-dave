# DAVE CVE tracker for Pi

Keep a daily, local list of the CVEs that affect your GitHub repositories, with the affected apps, whether a fix exists, and which ones are known to be exploited. Personal and work accounts are kept apart.

This is an early alpha.

## Set up

You need the [GitHub CLI](https://cli.github.com), signed in to an account that can read Dependabot alerts on the repositories you want to watch.

```sh
pi install npm:pi-dave-cve
```

Then, in Pi:

```text
/dave cve account enable personal YOUR-LOGIN
/dave cve watch add personal OWNER/REPO, OWNER/REPO
/dave cve refresh
/dave cve report
```

It adds its commands to `/dave` when [pi-dave](https://www.npmjs.com/package/pi-dave) is installed. Without it, use `/cve` in place of `/dave cve`, also for commands you copy from the report.

## Commands

| Command | What it does |
|---|---|
| `/dave cve` | Show each account, its counts, last refresh and last error. |
| `/dave cve account enable personal\|work LOGIN` / `disable personal\|work` | Turn background refreshes on, after a confirmation, or off. Saved data is kept. |
| `/dave cve watch add\|remove personal\|work OWNER/REPO[, ...]` / `list` | Choose repositories, up to 200 per account. |
| `/dave cve refresh [personal\|work]` | Refresh now. |
| `/dave cve report [personal\|work]` | Open the report page in your browser. |
| `/dave cve snooze personal\|work CVE-ID DAYS [reason]` / `unsnooze` | Hide a CVE for 1 to 30 days. It returns sooner if its risk grows. |
| `/dave cve app personal\|work OWNER/REPO [path=DIR] exposure=public\|internal env=prod\|staging\|dev` | Say how exposed an app is. Untagged apps rank as public production. |

## What it reads and saves

- Nothing is read until you turn an account on. After that, starting Pi in a terminal refreshes data more than a day old.
- It reads open Dependabot alerts with that account's `gh` credential, which it never prints or saves. It never signs in for you.
- It downloads the public CISA KEV and FIRST EPSS lists whole, so no lookup shows which CVEs you have.
- Results stay in the `cve` folder of your Pi agent directory, readable only by you. Nothing is sent to a model, and no repository is changed.

It sees only what Dependabot reports to that credential. A failed or incomplete refresh does not mean you have no CVEs.

## License

[MIT](LICENSE). DAVE is provided as is.
