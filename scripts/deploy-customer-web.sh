#!/usr/bin/env bash
# Run on the VM from a checkout already updated to the intended revision.
set -euo pipefail
project_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$project_dir"
app="${1:-customer-web}"
case "$app" in
  customer-web) default_root="${CUSTOMER_WEB_ROOT:-/var/www/mumbaicollections.in}" ;;
  employee-panel) default_root=/var/www/employee.mumbaicollections.in ;;
  admin-dashboard) default_root=/var/www/admin.mumbaicollections.in ;;
  *) echo "Unknown storefront or staff app: $app" >&2; exit 1 ;;
esac
app_dir="apps/$app"
web_root=$(realpath -e -- "${2:-$default_root}")
case "$web_root" in /var/www/*) ;; *) echo 'Expected an existing web root under /var/www.'; exit 1 ;; esac
test -f "$web_root/index.html"
sudo -v
# Repair only build directories left root-owned by older Docker builds.
for directory in "$app_dir/node_modules" "$app_dir/dist"; do
  if [ -d "$directory" ]; then
    build_directory=$(realpath -e -- "$directory")
    case "$build_directory" in "$project_dir/$app_dir/"*) ;; *) echo 'Build directory resolves outside the app.'; exit 1 ;; esac
    sudo chown -hR -- "$(id -u):$(id -g)" "$build_directory"
  fi
done
sudo docker run --rm --memory=2g --memory-swap=3g --cpus=1 \
  --user "$(id -u):$(id -g)" \
  -e CI=true -e HOME=/tmp/mumbai-build-home -e COREPACK_HOME=/tmp/mumbai-corepack \
  -v "$project_dir:/workspace" -w "/workspace/$app_dir" \
  node:24-slim sh -ec 'mkdir -p "$HOME"; corepack pnpm install --frozen-lockfile --child-concurrency=1; corepack pnpm build'
test -s "$app_dir/dist"/index.html
# Retain old hashed chunks for customers resuming older open sessions.
sudo mkdir -p "$web_root/assets"
sudo cp -r "$app_dir/dist"/assets/. "$web_root/assets/"
# Publish Vite's root public files, including manifest and Apple/Android icons.
while IFS= read -r -d '' entry; do
  case "$(basename "$entry")" in assets|index.html) continue ;; esac
  sudo cp -r -- "$entry" "$web_root/"
done < <(find "$app_dir/dist" -mindepth 1 -maxdepth 1 -print0)
sudo cp "$app_dir/dist"/index.html "$web_root/index.html.new"
sudo chmod 644 "$web_root/index.html.new"
sudo mv -f "$web_root/index.html.new" "$web_root/index.html"
echo "Deployed $app to $web_root."
