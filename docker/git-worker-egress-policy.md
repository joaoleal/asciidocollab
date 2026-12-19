# Git-worker network egress policy

The git-worker container is the only service in this stack that talks to a remote outside
the deployment (cloning/fetching/pushing a project's connected git repository). It must run
**deny-by-default**: no host is reachable except those on the configured allowlist.

This is enforced at two layers, and both are required — neither alone is sufficient:

1. **Runtime (this repository)**: before any git network operation, `apps/git-worker` resolves
   the remote's host and rejects it unless it is present in `git.egress.allowedHosts`
   (env `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS`, defaulting to `github.com`, `gitlab.com`,
   `bitbucket.org`) — see `apps/git-worker/src/git/egress-allowlist.ts`. It also validates the
   resolved address is not private/link-local, closing a DNS-rebinding path around an
   otherwise-allowlisted hostname, and pairs with `apps/git-worker/src/git/run-git-command.ts`
   disabling cross-host HTTP redirects (`http.followRedirects=false`), so a malicious remote
   cannot bounce the connection to a different host after the allowlist check has passed.
2. **Network layer (this file)**: a crafted request from inside a compromised worker process
   must not be able to bypass the runtime check by talking to the network directly. This
   requires infrastructure this repository does not provision — a network policy, egress
   proxy, or firewall configured by whoever deploys the stack. The fragments below are that
   configuration, kept in sync with the same allowlist the runtime enforces.

Whichever fragment is adopted, keep its allowlist identical to
`ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS` — the runtime config is the single source of truth for
which hosts are permitted; the network layer only needs to agree with it. Every setting named
here is listed with its default and an example in
[Git repository sync](../CONFIGURATION.md#git-repository-sync).

## Self-hosted GitLab and GitHub Enterprise Server

Add the server's host name to `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS` (on the worker and the API)
and to the network-layer fragment you use, for example `.gitlab.example.com` in the Squid ACL or
`matchName: gitlab.example.com` in the Cilium policy. The host must resolve to a **public**
address unless the administrator also lists it on `ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS`.

A server reachable only on a private network (`gitlab.internal` at `10.0.12.7`) is connected that
way:

```sh
ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS=github.com,gitlab.com,bitbucket.org,gitlab.internal
ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS=gitlab.internal
ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH=/run/git-ca/company-ca.pem   # if your own CA signed it
```

The worker then contains it like a user-named Data Center server, without the Bitbucket probe: every
address the host resolves to is checked (private networks allowed; loopback, link-local, cloud
metadata, unspecified and multicast refused), and git, git-lfs and the webhook calls are pinned to
the checked addresses through the worker's own CONNECT proxy, LFS gateway and pinned HTTPS
connections. Those connections **ignore `HTTPS_PROXY`**, so the network layer must let the worker
reach the server directly, on its HTTPS port, for example a Cilium `toCIDR: [10.0.12.7/32]` rule
or a NetworkPolicy `ipBlock`. Without the internal listing, users see "gitlab.internal resolves to
a private network address" and the code `remote_host_private_address`.
`ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS` only exempts loopback, and the worker refuses to start
with it when `NODE_ENV=production`.

## Bitbucket Data Center (self-hosted)

A Data Center server can be reached two ways.

**1. A server the user names when connecting (default).** The connect, import and initialize forms
ask for the *Data Center server URL* (`https://host[:port][/context]`). The repository URL must be an
`/scm/PROJECT/repo.git` clone URL under that server, and the server URL is stored with the
connection's credential. No administrator has to add the host anywhere. In exchange, the worker
contains the connection as follows:

- **One host, one connection.** The exemption covers only provider `bitbucket-datacenter`, only the
  exact host and port of the stored server URL, and only operations on that connection (git, the
  `application-properties` probe, the webhook API, and the branch lookup the forms run before
  saving). Every other remote still has to pass
  `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS`.
- **No special-purpose addresses.** The host is resolved once. Every address it resolves to must be
  an ordinary public address or a private-network one: RFC 1918 (`10/8`, `172.16/12`,
  `192.168/16`), carrier-grade NAT (`100.64/10`) or IPv6 unique-local (`fc00::/7`). The worker checks
  IPv4 embedded in IPv6 (mapped, compatible, NAT64, 6to4) as the IPv4 it carries. Loopback,
  link-local (`169.254/16`, which holds the cloud metadata endpoint, and `fe80::/10`), unspecified,
  multicast and reserved addresses are always refused.
- **Admin deny list.** Ranges in `ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS` are refused even
  though they are private, for example the subnets of your databases or Kubernetes API. The cloud
  host-service addresses inside private ranges (AWS `fd00:ec2::254`/`fd00:ec2::253`, GCP
  `fd20:ce::254`, Oracle `fd00:c1::a9fe:a9fe`, Azure `168.63.129.16`, Alibaba `100.100.100.200`) are
  refused without being listed.
- **Pinned address.** The vetted address is pinned for the whole operation. git gets
  `-c http.curloptResolve=host:port:address` and `-c http.proxy=` a loopback CONNECT proxy inside
  the worker that tunnels only to that server, at that address; inherited proxy variables are dropped
  for these calls. The probe and webhook calls connect to that address directly, with SNI and certificate checks on the host name. A DNS
  answer that changes in between (DNS rebinding) cannot redirect the connection.
- **Large files stay on the server.** git-lfs contacts whatever address the server's answer names,
  and it never uses a proxy for a loopback address, so neither setting above contains it. For a
  user-named server git-lfs therefore talks only to a gateway inside the worker, opened on loopback
  under an unguessable path for the one git call that moves large files. The gateway makes the
  outgoing connections itself: to the admitted host and port, at the pinned address, with the
  certificate verified. A transfer address on any other host or port is refused, loopback included, and
  a redirect is never followed. A Data Center server that keeps its large files under another host name
  (an object store, or a base URL that differs from the address users connect with) does not work.
- **HTTPS only, verified.** No plain HTTP, no redirects, TLS verification always on (a private CA is
  trusted through `ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH`).
- **It must be Bitbucket.** Before git, or any token, is sent to the server, the worker calls the
  unauthenticated `GET <server>/rest/api/1.0/application-properties` without credentials. It
  requires a JSON answer with a version, a build number and a display name containing "Bitbucket".
  Anything else is refused with the fixed code `not_bitbucket_datacenter_server`, and the server's
  answer is never echoed back. A positive answer is remembered for ten minutes per server and
  address.
- **Audited.** Connect, import, initialize and credential rotation record the server URL in the
  audit log.

Set `ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS=disabled` on the worker to turn this off (and on the API too, so the web dialogs show Data Center as turned off instead of letting a user fill in a connection the worker will refuse). Every Data
Center connection then has to pass the allowlist (route 2), and a refused one reports
`datacenter_servers_disabled`.

**What this leaves open, plainly:** any user allowed to connect a repository can make the worker
open an HTTPS connection to **any private-network or public host and port** that is not in the deny
list. The probe goes first and carries no credentials. Its error codes still tell the user whether something
there answers HTTPS, and whether it looks like Bitbucket (`remote_address_not_permitted`,
`repository_unreachable` or `not_bitbucket_datacenter_server`): a coarse internal port scan. The
probe is a fingerprint, not an authentication: a server the user controls on the internal network
can answer like Bitbucket and then receive git traffic. It only ever receives the token the same
user typed for it. git, git-lfs, the probe and the webhook calls to a user-named server all connect
directly (through the worker's own pinning proxy for git and its gateway for git-lfs) and ignore
`HTTPS_PROXY`, so the worker needs a direct route to those servers. A local checkout, merge or stash
contacts no server at all: an LFS object the worker did not download beforehand makes it fail. On an
allowlisted host git-lfs still follows the transfer addresses that host names, as GitHub and others
use a separate object store, so an allowlisted host is trusted to that extent. The network layer below
therefore decides what the worker can reach in the end. If users must not reach some internal range, deny it
there as well as in `ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS`.

For the network layer, allow the worker HTTPS to the private ranges your Data Center servers live
in, on their ports (Data Center's default is `7990`; the Squid default `SSL_ports`/`Safe_ports` ACLs
only cover 443/80), and nothing else internal.

**2. The allowlist, when user-named servers are disabled.** With
`ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS=disabled`, a Data Center host must be on
`ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS` on **both** `apps/api` and `apps/git-worker`, and on the
network-layer fragment you use (for example `.bitbucket.example.com` in the Squid ACL, or
`matchName: bitbucket.example.com` in the Cilium policy). On this route the original rules apply:
the host must resolve to a public address, and no probe is made. A connection still states its
server URL, and the repository URL must sit under it.

## Provider API hosts (live-update webhooks)

When `ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL` is set, the worker also calls the provider's REST
API to register a push webhook on each connected repository and to delete it on disconnect. Those
calls go to hosts git itself never contacts:

| Provider | API host the network layer must allow |
|---|---|
| GitHub | `api.github.com` (GitHub Enterprise Server: the remote's own host, `/api/v3`) |
| Bitbucket Cloud | `api.bitbucket.org` |
| GitLab | the remote's own host (already allowed) |
| Bitbucket Data Center | the remote's own host (already allowed, or the user-named server with the same containment as its git traffic) |

Do **not** add the API hosts to `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS`: that list names the
*remotes* a project may connect to, and the worker only calls an API host on behalf of a remote
that is already on it. The API host gets the same private/loopback/link-local address check as a
remote (an internal host's API is reached at its checked address, like its git traffic), redirects
are not followed, and each call has a timeout
(`ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_PROVIDER_TIMEOUT_MS`). Only the network layer needs the API
hosts: the Squid ACL below already covers them (`.github.com` and `.bitbucket.org` match
subdomains), while the Cilium policy lists them explicitly.

Calls to a public API host use Node's built-in `fetch`, which ignores `HTTPS_PROXY` unless
`NODE_USE_ENV_PROXY=1` is set (Node 24), and trusts `ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH` like git. Behind an egress proxy, set it as in the fragment below,
or the calls fail and every repository stays on polling. Git itself reads `HTTPS_PROXY` either way.

If the API host is unreachable, registration is recorded as `provider_unreachable` and retried
later, and the repository keeps polling. Nothing else is affected.

## docker-compose: an egress-proxy sidecar

`docker-compose.prod.yml` gives `git-worker` its own outbound network, `git-egress`, with a direct
route out: the runtime check is active, the network layer is not. Add the proxy below to have both.

Plain Docker networks are not hostname-aware, so restricting a container to *specific remote
hostnames* (rather than an entire network) needs a forward proxy in front of it. `git-worker`
gets no direct route to the outside network; all its outbound traffic is forced through a
small proxy container whose ACL is the same host list.

Save this as `docker/docker-compose.egress.yml` and pass it as a second `-f` file:

```yaml
services:
  git-worker:
    environment:
      HTTPS_PROXY: http://git-egress-proxy:3128
      HTTP_PROXY: http://git-egress-proxy:3128
      NODE_USE_ENV_PROXY: "1"   # make the provider-API fetch calls use the proxy too
      NO_PROXY: postgres,api,collab   # internal traffic bypasses the proxy

  # Forward proxy: the worker's only route to the public internet. Its ACL is the network-layer half
  # of the allowlist above — keep the two in sync.
  git-egress-proxy:
    image: ubuntu/squid:latest
    networks: [git-egress, git-egress-out]
    volumes:
      - ./git-egress-allowlist.acl:/etc/squid/conf.d/allowlist.acl:ro

networks:
  git-egress:
    internal: true    # the worker loses its direct route; only the proxy is reachable
  git-egress-out: {}  # the proxy's own way out
```

`git-egress-allowlist.acl` (mounted read-only into the proxy) is a Squid ACL restricting
`CONNECT`/HTTP requests to the allowlisted hosts, for example:

```
acl allowed_git_hosts dstdomain .github.com .gitlab.com .bitbucket.org
http_access allow allowed_git_hosts
http_access deny all
```

## Kubernetes: NetworkPolicy

A vanilla Kubernetes `NetworkPolicy` matches IP/CIDR blocks, not hostnames, so it cannot express
"only `github.com`" directly. Combine one of two approaches:

- **CNI with FQDN-aware egress** (e.g. Cilium): restrict by hostname directly.

  ```yaml
  apiVersion: cilium.io/v2
  kind: CiliumNetworkPolicy
  metadata:
    name: git-worker-egress
  spec:
    endpointSelector:
      matchLabels: {app: git-worker}
    egress:
      - toFQDNs:
          - matchName: github.com
          - matchName: gitlab.com
          - matchName: bitbucket.org
          - matchName: api.github.com      # provider webhook registration
          - matchName: api.bitbucket.org
      - toEndpoints:       # DNS resolution itself
          - matchLabels: {k8s-app: kube-dns}
        toPorts:
          - ports: [{port: "53", protocol: UDP}]
  ```

- **Plain `NetworkPolicy` + an egress proxy** (portable across any CNI): deny all pod egress
  except to DNS and the proxy sidecar/service, which applies the same hostname ACL as the
  docker-compose fragment above.

  ```yaml
  apiVersion: networking.k8s.io/v1
  kind: NetworkPolicy
  metadata:
    name: git-worker-egress
  spec:
    podSelector:
      matchLabels: {app: git-worker}
    policyTypes: [Egress]
    egress:
      - to: [{namespaceSelector: {}, podSelector: {matchLabels: {k8s-app: kube-dns}}}]
        ports: [{port: 53, protocol: UDP}, {port: 53, protocol: TCP}]
      - to: [{podSelector: {matchLabels: {app: git-egress-proxy}}}]
        ports: [{port: 3128, protocol: TCP}]
  ```

Either way, the pod spec sets `HTTPS_PROXY`/`HTTP_PROXY` and `NODE_USE_ENV_PROXY=1` (or the CNI enforces it transparently)
and `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS` to the same host list, exactly as in the
docker-compose fragment.
