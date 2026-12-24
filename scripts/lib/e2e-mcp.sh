#!/usr/bin/env bash
# The MCP server for the e2e stacks, local and CI alike. Source this after scripts/lib/proc.sh.
# `e2e_mcp_env` goes before the API starts, which needs the shared secret it exports; `e2e_mcp_start`
# goes after, because the server is a client of the API.

# e2e_mcp_env <port> <public URL> <API URL>
#
# The public URL is the API's ASCIIDOCOLLAB_API_FRONTEND_URL, never the port the server listens on: the
# protected resource and every token name it. No edge joins the two addresses in an e2e stack, so a client
# knows the server as `<public URL>/mcp` and sends to this port (apps/web/e2e/helpers/mcp.ts).
e2e_mcp_env() {
  # apps/web/e2e/helpers/mcp.ts reads the port to find the server.
  export ASCIIDOCOLLAB_MCP_PORT="$1"
  export ASCIIDOCOLLAB_MCP_PUBLIC_URL="$2"
  export ASCIIDOCOLLAB_MCP_AGENT_API_URL="$3"
  # The API and this server share it. The e2e helpers read it too, to call the agent interface directly.
  export ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET="${ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET:-e2e-local-agent-internal-secret-not-for-production}"
}

# Starts the server and returns once it answers its health check. Fails when it exits first, is still
# silent after a minute, or finds its port taken: the other process could answer the check in its place.
e2e_mcp_start() {
  if (exec 3<>"/dev/tcp/127.0.0.1/$ASCIIDOCOLLAB_MCP_PORT") 2>/dev/null; then
    echo "Port $ASCIIDOCOLLAB_MCP_PORT, the MCP server's, is already in use." >&2
    return 1
  fi
  node "$ROOT/apps/mcp/dist/index.js" &
  MCP_PID=$!
  for _ in $(seq 1 120); do
    if ! kill -0 "$MCP_PID" 2>/dev/null; then
      echo "The MCP server exited before it answered on port $ASCIIDOCOLLAB_MCP_PORT." >&2
      return 1
    fi
    curl -sf --max-time 2 "http://127.0.0.1:$ASCIIDOCOLLAB_MCP_PORT/health" &>/dev/null && return 0
    sleep 0.5
  done
  echo "The MCP server did not answer on port $ASCIIDOCOLLAB_MCP_PORT within a minute." >&2
  return 1
}

e2e_mcp_stop() {
  stop_tree "${MCP_PID:-}"
}
