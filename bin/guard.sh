PROJECT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLUSTER="ecsp"
CONTEXT="kind-$CLUSTER"
CONFIG="$PROJECT/.kube/kind-$CLUSTER.yaml"

stop() { echo "Stopped: $*" >&2; exit 1; }

export KUBECONFIG="$CONFIG"
unset HELM_KUBECONTEXT HELM_KUBEAPISERVER HELM_KUBETOKEN HELM_KUBECAFILE HELM_KUBEASUSER HELM_NAMESPACE

require_kind_cluster() {
  [ -f "$CONFIG" ] || stop "the kind cluster does not exist yet. Run bin/ecsp-cluster create"
  local servers
  servers="$(sed -nE 's/^[[:space:]]*(- )?server:[[:space:]]*//p' "$CONFIG" | tr -d "\"'")"
  [ -n "$servers" ] || stop "$CONFIG contains no cluster"
  while IFS= read -r server; do
    [[ "$server" =~ ^https://127\.0\.0\.1:[0-9]+/?$ ]] || stop "$CONFIG points to a cluster that is not on this laptop"
  done <<< "$servers"
}

refuse_other_clusters() {
  local arg
  for arg in "$@"; do
    case "$arg" in
      --) return ;;
      --kubeconfig|--kubeconfig=*|--context|--context=*|--cluster|--cluster=*|--server|--server=*|-s|-s?*|--kube-context|--kube-context=*|--kube-apiserver|--kube-apiserver=*)
        stop "$arg is not allowed here; this command only works with $CONTEXT" ;;
    esac
  done
}
