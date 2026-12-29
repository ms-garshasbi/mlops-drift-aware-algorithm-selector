#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(cd "$(mktemp -d)" && pwd -P)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/fake" "$TMP/project/.kube"
cp -R "$HERE/bin" "$TMP/project/bin"
for tool in kubectl helm kind; do
  printf '#!/usr/bin/env bash\necho "REACHED %s KUBECONFIG=$KUBECONFIG $*"\n' "$tool" > "$TMP/fake/$tool"; chmod +x "$TMP/fake/$tool"
done
CONFIG="$TMP/project/.kube/kind-ecsp.yaml"
export PATH="$TMP/fake:$PATH" KUBECONFIG="$TMP/real-cluster.yaml" HELM_KUBECONTEXT=real

passed=0; failed=0
run() { OUT="$("$TMP/project/bin/$1" "${@:2}" 2>&1)"; }
result() { if [ "$1" = 0 ]; then passed=$((passed + 1)); echo "ok   $2"; else failed=$((failed + 1)); echo "FAIL $2"; echo "     $OUT"; fi; }
refused() { local name="$1"; shift; if run "$@"; then result 1 "$name"; elif [[ "$OUT" == *REACHED* || "$OUT" != *Stopped:* ]]; then result 1 "$name"; else result 0 "$name"; fi; }
allowed() { local name="$1" expect="$2"; shift 2; if run "$@" && [[ "$OUT" == *REACHED* && "$OUT" == *"$expect"* && "$OUT" != *real* ]]; then result 0 "$name"; else result 1 "$name"; fi; }
servers() { : > "$CONFIG"; for s in "$@"; do echo "    server: $s" >> "$CONFIG"; done; }

refused "no kind cluster yet: kubectl" ecsp-kubectl get pods
refused "no kind cluster yet: helm" ecsp-helm list
servers https://cluster.example.com:6443
refused "config points to a remote cluster" ecsp-kubectl get pods
servers https://127.0.0.1:6443 https://10.0.0.5:6443
refused "one of two clusters is remote" ecsp-kubectl get pods
servers https://127.0.0.1.example.com:6443
refused "a remote name that looks local" ecsp-kubectl get pods
: > "$CONFIG"
refused "config without a cluster" ecsp-kubectl get pods

servers https://127.0.0.1:6443
allowed "kubectl uses the project's config and context" "KUBECONFIG=$CONFIG --kubeconfig $CONFIG --context kind-ecsp get pods" ecsp-kubectl get pods
allowed "helm uses the project's config and context" "KUBECONFIG=$CONFIG --kubeconfig $CONFIG --kube-context kind-ecsp list" ecsp-helm list
allowed "kind deletes only this project's cluster" "delete cluster --name ecsp --kubeconfig $CONFIG" ecsp-cluster delete
allowed "options after -- belong to the container" "exec pod -- psql -s x" ecsp-kubectl exec pod -- psql -s x
for option in --context=other --kubeconfig=other --cluster=other --server=other -shttps://other; do
  refused "kubectl refuses $option" ecsp-kubectl get pods "$option"
done
for option in --context --kubeconfig --cluster --server -s; do
  refused "kubectl refuses $option other" ecsp-kubectl "$option" other get pods
done
for option in --kube-context --kubeconfig --kube-apiserver; do
  refused "helm refuses $option other" ecsp-helm list "$option" other
done
echo "$passed passed, $failed failed"
[ "$failed" = 0 ]
