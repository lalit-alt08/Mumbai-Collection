#!/usr/bin/env bash
# Run on the VM from a checkout already updated to the intended revision.
set -euo pipefail
project_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$project_dir"
web_root=$(realpath -e -- "${CUSTOMER_WEB_ROOT:-/var/www/mumbaicollections.in}")
case "$web_root" in /var/www/*) ;; *) echo 'Expected an existing web root under /var/www.'; exit 1 ;; esac
test -f "$web_root/index.html"
sudo -v
# Repair only build directories left root-owned by older Docker builds.
for directory in apps/customer-web/node_modules apps/customer-web/dist; do
  if [ -d "$directory" ]; then
    build_directory=$(realpath -e -- "$directory")
    case "$build_directory" in "$project_dir"/apps/customer-web/*) ;; *) echo 'Build directory resolves outside the app.'; exit 1 ;; esac
    sudo chown -hR -- "$(id -u):$(id -g)" "$build_directory"
  fi
done
sudo docker run --rm --memory=2g --memory-swap=3g --cpus=1 \
  --user "$(id -u):$(id -g)" \
  -e CI=true -e HOME=/tmp/mumbai-build-home -e COREPACK_HOME=/tmp/mumbai-corepack \
  -v "$project_dir:/workspace" -w /workspace/apps/customer-web \
  node:24-slim sh -ec 'mkdir -p "$HOME"; corepack pnpm install --frozen-lockfile --child-concurrency=1; corepack pnpm build'
test -s apps/customer-web/dist/index.html
# Retain old hashed chunks for customers resuming older open sessions.
sudo mkdir -p "$web_root/assets"
sudo cp -r apps/customer-web/dist/assets/. "$web_root/assets/"
# Publish Vite's root public files, including manifest and Apple/Android icons.
while IFS= read -r -d '' entry; do
  case "$(basename "$entry")" in assets|index.html) continue ;; esac
  sudo cp -r -- "$entry" "$web_root/"
done < <(find apps/customer-web/dist -mindepth 1 -maxdepth 1 -print0)
sudo cp apps/customer-web/dist/index.html "$web_root/index.html.new"
sudo chmod 644 "$web_root/index.html.new"
sudo mv -f "$web_root/index.html.new" "$web_root/index.html"
echo 'Customer storefront and PWA public files deployed.'
