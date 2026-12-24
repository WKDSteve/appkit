//! The real network of the link: reqwest with rustls and the Mozilla roots. No redirects (an answer that points
//! elsewhere is an answer, never followed with the token), no cookies, no proxy of the system, a time limit for the
//! whole request and a byte limit checked while the body is read.

use std::time::Duration;

use crate::link::{BoxFuture, Limits, Method, NetError, Request, Response, Transport};
use crate::release::{Answer, Failed, Patience, Sink, Web};

/// The transport of an app.
pub struct NetTransport {
    client: reqwest::Client,
}

/// How long a connection may take to open.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

impl NetTransport {
    /// # Errors
    ///
    /// The TLS backend could not be set up (a fault of the build).
    pub fn new() -> Result<Self, String> {
        Ok(Self { client: client()? })
    }
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .use_rustls_tls()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .connect_timeout(CONNECT_TIMEOUT)
        .build()
        .map_err(|e| format!("no HTTP client: {e}"))
}

/// The word for an error before an answer: it says what to check, never where.
fn unreachable(error: &reqwest::Error) -> NetError {
    if error.is_connect() {
        NetError::Unreachable("connect")
    } else if error.is_timeout() {
        NetError::Unreachable("timeout")
    } else {
        NetError::Unreachable("request")
    }
}

impl Transport for NetTransport {
    fn send(&self, request: Request, limits: Limits) -> BoxFuture<'_, Result<Response, NetError>> {
        Box::pin(async move {
            let method = match request.method {
                Method::Get => reqwest::Method::GET,
                Method::Post => reqwest::Method::POST,
            };
            let mut builder = self
                .client
                .request(method, &request.url)
                .timeout(limits.timeout);
            for (name, value) in &request.headers {
                builder = builder.header(*name, value);
            }
            if request.method == Method::Post {
                builder = builder.body(request.body);
            }
            let started = tokio::time::Instant::now();
            let mut answer = match builder.send().await {
                Ok(a) => a,
                // Not connected: nothing reached the hub. Anything later (a timeout after the request was written,
                // a reset): it may have.
                Err(e) if e.is_connect() || e.is_builder() => return Err(unreachable(&e)),
                Err(_) => return Err(NetError::AnswerLost),
            };
            if answer
                .content_length()
                .is_some_and(|n| n > limits.max_bytes as u64)
            {
                return Err(NetError::TooLarge);
            }
            let header = |name: reqwest::header::HeaderName| {
                answer
                    .headers()
                    .get(name)
                    .and_then(|v| v.to_str().ok())
                    .filter(|v| v.len() <= 200)
                    .map(str::to_owned)
            };
            let content_type = header(reqwest::header::CONTENT_TYPE);
            let etag = header(reqwest::header::ETAG);
            let status = answer.status().as_u16();
            let mut body = Vec::new();
            loop {
                let left = limits.timeout.saturating_sub(started.elapsed());
                let chunk = match tokio::time::timeout(left, answer.chunk()).await {
                    Ok(Ok(Some(chunk))) => chunk,
                    Ok(Ok(None)) => break,
                    Ok(Err(_)) | Err(_) => return Err(NetError::AnswerLost),
                };
                if body.len() + chunk.len() > limits.max_bytes {
                    return Err(NetError::TooLarge);
                }
                body.extend_from_slice(&chunk);
            }
            Ok(Response {
                status,
                content_type,
                etag,
                body,
            })
        })
    }
}

/// The web of [`crate::release`]: a client of its own, so nothing of the link to the hub can go along.
pub struct NetWeb {
    client: reqwest::Client,
}

impl NetWeb {
    /// # Errors
    ///
    /// The TLS backend could not be set up (a fault of the build).
    pub fn new() -> Result<Self, String> {
        Ok(Self { client: client()? })
    }
}

impl Web for NetWeb {
    fn get<'a>(
        &'a self,
        url: &'a str,
        patience: Patience,
        sink: &'a mut Sink<'a>,
    ) -> BoxFuture<'a, Result<Answer, Failed>> {
        Box::pin(async move {
            let whole = async {
                let sent = tokio::time::timeout(patience.idle, self.client.get(url).send());
                let mut answer = match sent.await {
                    Ok(Ok(answer)) => answer,
                    Ok(Err(_)) | Err(_) => return Err(Failed::Offline),
                };
                let status = answer.status();
                if status.is_redirection() {
                    let to = answer.headers().get(reqwest::header::LOCATION);
                    let to = to.and_then(|v| v.to_str().ok()).unwrap_or_default();
                    return Ok(Answer::Moved(to.to_owned()));
                }
                if status != reqwest::StatusCode::OK {
                    return Ok(Answer::Status(status.as_u16()));
                }
                loop {
                    match tokio::time::timeout(patience.idle, answer.chunk()).await {
                        Ok(Ok(Some(bytes))) => sink(&bytes)?,
                        Ok(Ok(None)) => return Ok(Answer::Whole),
                        Ok(Err(_)) | Err(_) => return Err(Failed::CutOff),
                    }
                }
            };
            tokio::time::timeout(patience.total, whole)
                .await
                .unwrap_or(Err(Failed::CutOff))
        })
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    use super::*;
    use crate::release::Source;

    /// A server for one request on the loopback: writes `head`, then keeps the connection open for `hold`.
    fn serve(head: &'static [u8], hold: Duration) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/file", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut asked = [0u8; 4096];
            let n = stream.read(&mut asked).unwrap();
            let asked = String::from_utf8_lossy(&asked[..n]).to_lowercase();
            assert!(!asked.contains("authorization") && !asked.contains("cookie"));
            stream.write_all(head).unwrap();
            std::thread::sleep(hold);
        });
        url
    }

    async fn get(url: &str, patience: Patience) -> (Result<Answer, Failed>, Vec<u8>) {
        let mut body = Vec::new();
        let answer = NetWeb::new()
            .unwrap()
            .get(url, patience, &mut |bytes| {
                body.extend_from_slice(bytes);
                Ok(())
            })
            .await;
        (answer, body)
    }

    const CALM: Patience = Patience {
        idle: Duration::from_secs(20),
        total: Duration::from_secs(20),
    };
    const NONE: Duration = Duration::ZERO;

    #[tokio::test]
    async fn the_web_gives_the_body_and_leaves_a_redirect_to_the_caller() {
        let url = serve(b"HTTP/1.1 200 OK\r\ncontent-length: 5\r\n\r\nhello", NONE);
        assert_eq!(
            get(&url, CALM).await,
            (Ok(Answer::Whole), b"hello".to_vec())
        );
        let url = serve(
            b"HTTP/1.1 302 Found\r\nlocation: https://github.com/x\r\ncontent-length: 4\r\n\r\nbody",
            NONE,
        );
        let moved = Answer::Moved("https://github.com/x".to_owned());
        assert_eq!(get(&url, CALM).await, (Ok(moved), vec![]));
        let url = serve(b"HTTP/1.1 503 No\r\ncontent-length: 4\r\n\r\nbody", NONE);
        assert_eq!(get(&url, CALM).await, (Ok(Answer::Status(503)), vec![]));
    }

    #[tokio::test]
    async fn the_web_tells_no_way_from_an_answer_that_stops() {
        let gone = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/file", gone.local_addr().unwrap());
        drop(gone);
        assert_eq!(get(&url, CALM).await.0, Err(Failed::Offline));
        // Closed before the announced end.
        let half = b"HTTP/1.1 200 OK\r\ncontent-length: 50\r\n\r\nhalf";
        assert_eq!(get(&serve(half, NONE), CALM).await.0, Err(Failed::CutOff));
        // Open, and silent for longer than allowed: the limit ends it, not the server.
        let started = std::time::Instant::now();
        let url = serve(half, Duration::from_secs(20));
        let short = Patience {
            idle: Duration::from_millis(300),
            total: Duration::from_secs(20),
        };
        assert_eq!(get(&url, short).await.0, Err(Failed::CutOff));
        let url = serve(half, Duration::from_secs(20));
        let short = Patience {
            idle: Duration::from_secs(20),
            total: Duration::from_millis(300),
        };
        assert_eq!(get(&url, short).await.0, Err(Failed::CutOff));
        assert!(started.elapsed() < Duration::from_secs(15));
    }

    /// By hand: the redirects and the hosts GitHub uses today, with a real package.
    #[tokio::test]
    #[ignore = "asks GitHub"]
    async fn a_real_release_is_read_and_loaded() {
        let source = Source {
            repository: "WKDSteve/testing-desktop",
            tag: "android-dev",
            schema: "testing-android-dev/1",
            record: "android.json",
            sums: "SHA256SUMS-android",
        };
        let web = NetWeb::new().unwrap();
        let offer = source.look(&web).await.unwrap();
        let dir = appkit_scratch::Scratch::new("release-real");
        let to = dir.join("update.apk");
        source
            .load(&web, &offer, &to, &mut |_, _| {})
            .await
            .unwrap();
        assert_eq!(std::fs::metadata(&to).unwrap().len(), offer.bytes);
    }
}
