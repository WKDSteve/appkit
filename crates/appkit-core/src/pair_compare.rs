//! The commitment and the comparison number of a pairing that is asked for without a code.
//!
//! The phone first sends the commitment, the hub then sends its id and its random value, and only then does the
//! phone show its own values. Both sides compute the number themselves, so neither can turn it to a number of its
//! choice after having seen the other's part. The examples both sides are held to are
//! `ui-kit/src/pair-compare.golden.json`.

use sha2::{Digest, Sha256};

/// The first field of a commitment. Raised together with any change of what is hashed.
const COMMIT_LABEL: &str = "appkit-pair-commit/1";
/// The first field of a comparison number.
const COMPARE_LABEL: &str = "appkit-pair-compare/1";

/// What the phone brings: the name it wants to be known by, its public keys and its random value, each as the text
/// that goes over the wire.
#[derive(Debug, Clone, Copy)]
pub struct Offer<'a> {
    pub name: &'a str,
    pub key: &'a str,
    pub confirm_key: Option<&'a str>,
    pub r_phone: &'a str,
}

/// The one spelling of an origin that goes into the number, so that two ways of writing one address give one
/// number: scheme and host in lower case, no dot at the end of the host, the default port left out, no path.
/// `None` for what is not an `http` or `https` origin. The hub takes its origin from its own settings, never from
/// a header of a request.
#[must_use]
pub fn canonical_origin(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let lower = lower.strip_suffix('/').unwrap_or(&lower);
    let (scheme, rest) = lower.split_once("://")?;
    let default = match scheme {
        "https" => 443,
        "http" => 80,
        _ => return None,
    };
    let (host, port) = match rest.rsplit_once(':') {
        Some((host, port)) if !port.contains(']') => {
            if !port.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            (host, Some(port.parse::<u16>().ok().filter(|p| *p != 0)?))
        }
        _ => (rest, None),
    };
    let host = host.strip_suffix('.').unwrap_or(host);
    let name = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.');
    let fits = match host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        Some(v6) => !v6.is_empty() && v6.bytes().all(|b| b.is_ascii_hexdigit() || b == b':'),
        None => !host.is_empty() && !host.ends_with('.') && host.bytes().all(name),
    };
    if !fits {
        return None;
    }
    Some(match port.filter(|p| *p != default) {
        Some(port) => format!("{scheme}://{host}:{port}"),
        None => format!("{scheme}://{host}"),
    })
}

/// Each field with its length in front, so that no value can slide into the next.
fn digest(fields: &[&str]) -> [u8; 32] {
    let mut hash = Sha256::new();
    for field in fields {
        let length = u32::try_from(field.len()).unwrap_or(u32::MAX);
        hash.update(length.to_be_bytes());
        hash.update(field.as_bytes());
    }
    hash.finalize().into()
}

/// The commitment to an offer, as hex.
#[must_use]
pub fn commitment(offer: &Offer<'_>) -> String {
    digest(&[
        COMMIT_LABEL,
        offer.name,
        offer.key,
        offer.confirm_key.unwrap_or(""),
        offer.r_phone,
    ])
    .iter()
    .map(|byte| format!("{byte:02x}"))
    .collect()
}

/// The six digits both sides show: `origin` is what the phone speaks to, `hub` and `r_hub` are what the hub
/// answered the commitment with.
#[must_use]
pub fn number(origin: &str, hub: &str, offer: &Offer<'_>, r_hub: &str) -> String {
    let hash = digest(&[
        COMPARE_LABEL,
        origin,
        hub,
        offer.name,
        offer.key,
        offer.confirm_key.unwrap_or(""),
        offer.r_phone,
        r_hub,
    ]);
    let mut first = [0; 8];
    first.copy_from_slice(&hash[..8]);
    format!("{:06}", u64::from_be_bytes(first) % 1_000_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_examples_of_the_golden_file_hold() {
        let golden: serde_json::Value =
            serde_json::from_str(include_str!("../../../ui-kit/src/pair-compare.golden.json"))
                .unwrap();
        let cases = golden["cases"].as_array().unwrap();
        assert!(cases.len() >= 5);
        for case in cases {
            let of = |field: &str| case[field].as_str().unwrap();
            let offer = Offer {
                name: of("name"),
                key: of("key"),
                confirm_key: Some(of("confirm_key")).filter(|k| !k.is_empty()),
                r_phone: of("r_phone"),
            };
            assert_eq!(commitment(&offer), of("commit"), "{case}");
            assert_eq!(
                number(of("origin"), of("hub"), &offer, of("r_hub")),
                of("number"),
                "{case}"
            );
        }
        for origin in golden["origins"].as_array().unwrap() {
            assert_eq!(
                canonical_origin(origin["written"].as_str().unwrap()).as_deref(),
                origin["canonical"].as_str(),
                "{origin}"
            );
        }
        // The file holds a number with a leading zero and two offers that differ only in where one field ends.
        assert!(cases
            .iter()
            .any(|c| c["number"].as_str().unwrap().starts_with('0')));
    }
}
