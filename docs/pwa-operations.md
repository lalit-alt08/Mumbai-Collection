# Customer PWA operations

The customer app has no service worker, offline response cache, customer push or
background replay of mutations. Stock, cart and payment truth remain server-side.

The pre-React bootstrap is emitted as a content-hashed asset by Vite. Production
CSP already permits same-origin scripts; changing its implementation does not
require regenerating the hashes for the remaining inline theme/banner scripts.
The initial HTML provides branded loading feedback in installed mode and minimal
loading text in ordinary browser tabs before React starts. A manual
retry is revealed after 15 seconds if that shell still exists. It does not delay
startup or automatically reload stalled sessions. Google Fonts CSS is loaded
without blocking first paint, then activated by the bootstrap load listener.

Installed mode checks deployment freshness ten seconds after React readiness,
at most once per five minutes, with one in-flight request and an eight-second
abort deadline. Actual account, setup, checkout, payment return and tracking
routes defer updates. A pending update is applied only on safe browse navigation
or a later eligible app return. No interval polling was added.

Installation UI uses safe session storage. Historical installed flags do not
suppress genuine browser install events. Android installation promotion is
limited to Home and Categories; iPhone/iPad show no custom install message. Real-device
install/uninstall, Google auth, UPI return and keyboard tests remain release checks.
The particle background retains the requested continuous visible-tab animation,
including with Reduce Motion enabled. There is no application FPS cap. Hidden
tabs still pause it; operating-system scheduling remains outside app control.

## Deploy

After updating the intended Git checkout on the VM, run:

```sh
bash scripts/deploy-customer-web.sh
```

The script repairs ownership only in the app's existing dependency/build folders,
then runs the build under the SSH user's UID/GID with private writable temporary
HOME/Corepack cache paths. It builds once with bounded memory and sequential installation, publishes
hashed assets and root public files before atomically swapping index.html, and
keeps previous hashed assets. It does not restart Node, MySQL or WordPress.

## Cloudflare

On 12 December 2026, the existing dashboard was used to add and verify the active
rule `Cache public storefront bundles`. It matches only the customer and www
hosts, `/assets/` paths ending in `.js`, `.css` or `.woff2`. Edge retention is one
day; status codes >= 400 use No store. Existing API bypass and media rules remain
in place. Live entry-bundle probes returned HIT after activation, with occasional
MISS responses; this is not a promise that every edge request is a HIT.

HTML must remain no-store. Do not apply this static-file rule to APIs or HTML.
Do not purge all old assets during deployment. Probe a valid hashed asset twice,
a missing asset, HTML and an optional unauthenticated session endpoint after
release. Cache headers and CSP must still be checked on the actual deployed site.

## Long-idle startup symptom

The reported 30-40 second delay has not been reproduced on the affected phone.
Boot feedback, nonblocking font CSS, reduced duplicate update reads and static
edge caching address confirmed contributors and empty-screen presentation. They
do not establish that the underlying delay is fully eliminated. Capture a real
installed-app cold-reopen network/performance trace if it persists. Avoid force
logout, automatic checkout replay or extending banner waits as a workaround.
