//! The HTTPS client every online feature uses (map tiles, BRouter, the update check).
//! The operating system checks each site's certificate, as it does for a browser, so
//! certificates the computer or a company trusts work here too.

use std::time::Duration;

use ureq::tls::{RootCerts, TlsConfig};

/// Builds a client. With `status_as_error` off, error answers can be read like any other.
pub fn agent(timeout: Duration, status_as_error: bool) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(status_as_error)
        .tls_config(
            TlsConfig::builder()
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .build()
        .into()
}

/// A message for the user when the site's certificate was refused, or `None` for any
/// other failure. `site` is the address, such as "brouter.de".
pub fn certificate_problem(error: &ureq::Error, site: &str) -> Option<String> {
    let tls = match error {
        ureq::Error::Rustls(e) => e,
        // A refusal during the handshake arrives as an I/O error holding the TLS error.
        ureq::Error::Io(e) => e.get_ref()?.downcast_ref::<rustls::Error>()?,
        _ => return None,
    };
    matches!(tls, rustls::Error::InvalidCertificate(_)).then(|| {
        format!(
            "Can't check the security certificate of {site}. Check the computer's date and time, \
             and any antivirus or VPN that inspects web traffic."
        )
    })
}

#[cfg(test)]
pub fn assert_system_checks_certificates(agent: &ureq::Agent) {
    let tls = agent.config().tls_config();
    assert!(
        matches!(tls.root_certs(), RootCerts::PlatformVerifier),
        "the operating system must check certificates"
    );
    assert!(!tls.disable_verification(), "checking must stay on");
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustls::{CertificateError, Error as TlsError};

    fn during_handshake(e: TlsError) -> ureq::Error {
        // ureq reports handshake failures as an I/O error holding the TLS error.
        ureq::Error::Io(std::io::Error::new(std::io::ErrorKind::InvalidData, e))
    }

    #[test]
    fn certificate_errors_get_their_own_message() {
        let refused = || TlsError::InvalidCertificate(CertificateError::UnknownIssuer);
        for e in [during_handshake(refused()), ureq::Error::Rustls(refused())] {
            let msg = certificate_problem(&e, "brouter.de").expect("a certificate problem");
            assert!(msg.starts_with("Can't check the security certificate of brouter.de."));
            assert!(msg.contains("date and time") && !msg.contains("internet connection"));
        }
    }

    #[test]
    fn other_errors_are_not_certificate_problems() {
        for e in [
            ureq::Error::HostNotFound,
            ureq::Error::Io(std::io::ErrorKind::ConnectionRefused.into()),
            during_handshake(TlsError::HandshakeNotComplete),
        ] {
            assert_eq!(certificate_problem(&e, "brouter.de"), None, "{e}");
        }
    }

    /// Goes online. Run with `cargo test -- --ignored` to check real certificates.
    #[test]
    #[ignore]
    fn accepts_good_and_refuses_bad_certificates_online() {
        let a = agent(Duration::from_secs(15), false);
        for url in [
            "https://api.github.com",
            "https://brouter.de",
            "https://tile.openstreetmap.org",
        ] {
            a.get(url).call().unwrap_or_else(|e| panic!("{url}: {e}"));
        }
        for site in [
            "self-signed.badssl.com",
            "expired.badssl.com",
            "wrong.host.badssl.com",
        ] {
            // The test site sometimes drops connections, so try again when it does.
            let refused = (0..4).any(|_| {
                let e = a.get(format!("https://{site}")).call().unwrap_err();
                certificate_problem(&e, site).is_some()
            });
            assert!(refused, "{site}: no certificate problem reported");
        }
    }
}
