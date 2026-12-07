//! Who may connect.
//!
//! The web listener is bound to loopback and published by `tailscale serve`,
//! which proxies tailnet requests and adds `Tailscale-User-Login`. The sync
//! listener is on the LAN for the TV and answers only private addresses.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

use axum::extract::{ConnectInfo, Request, State};
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::AppState;
use crate::error::ApiError;

/// Loopback, RFC 1918, Tailscale's 100.64.0.0/10, IPv6 unique-local and
/// link-local. IPv4-mapped IPv6 addresses are judged by their IPv4 part.
pub fn is_private_peer(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => private_v4(v4),
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map_or_else(|| private_v6(v6), private_v4),
    }
}

fn private_v4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    ip.is_loopback() || ip.is_private() || ip.is_link_local() || (a == 100 && (64..=127).contains(&b))
}

fn private_v6(ip: Ipv6Addr) -> bool {
    let first = ip.segments()[0];
    ip.is_loopback() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
}

fn peer(request: &Request) -> Option<IpAddr> {
    request.extensions().get::<ConnectInfo<SocketAddr>>().map(|ConnectInfo(addr)| addr.ip())
}

/// LAN listener: private peers only (fail closed without a peer address).
pub async fn private_only(request: Request, next: Next) -> Response {
    match peer(&request) {
        Some(ip) if is_private_peer(ip) => next.run(request).await,
        other => {
            tracing::warn!(peer = ?other, path = request.uri().path(), "rejected peer outside the home network");
            ApiError::new(StatusCode::FORBIDDEN, "This server only answers on the home network.").into_response()
        }
    }
}

/// Web listener: loopback peers (`tailscale serve` connects from loopback)
/// and, when a login allowlist is set, only those Tailscale users.
pub async fn tailnet_only(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let ip = peer(&request);
    if !ip.is_some_and(is_private_peer) {
        tracing::warn!(peer = ?ip, "rejected non-private peer on the web listener");
        return ApiError::new(StatusCode::FORBIDDEN, "Open Joshflix through your tailnet.").into_response();
    }
    let allowed = &state.config().allowed_logins;
    if !allowed.is_empty() {
        let login = request
            .headers()
            .get("tailscale-user-login")
            .and_then(|v| v.to_str().ok())
            .map(str::to_ascii_lowercase);
        if !login.as_ref().is_some_and(|l| allowed.contains(l)) {
            tracing::warn!(login = ?login, "rejected Tailscale login");
            return ApiError::new(StatusCode::FORBIDDEN, "This Tailscale account can't use Joshflix.").into_response();
        }
    }
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_ranges() {
        let ok = |s: &str| is_private_peer(s.parse().unwrap());
        assert!(ok("127.0.0.1") && ok("192.168.1.10") && ok("10.0.0.2") && ok("100.100.1.2") && ok("::ffff:192.168.1.10"));
        assert!(ok("fd7a:115c:a1e0::1"));
        assert!(!ok("8.8.8.8") && !ok("100.128.0.1") && !ok("2001:4860::1"));
    }
}
