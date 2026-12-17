use std::env;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::process::ExitCode;
use std::time::{Duration, Instant};

fn ready(port: u16) -> io::Result<bool> {
    let deadline = Instant::now() + Duration::from_secs(3);
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut socket = TcpStream::connect_timeout(&address, Duration::from_secs(2))?;
    socket.set_write_timeout(Some(deadline.saturating_duration_since(Instant::now())))?;
    // The mail plan requires a PROXY header from trusted loopback connections.
    let source = socket.local_addr()?.port();
    let request = format!(
        "PROXY TCP4 127.0.0.1 127.0.0.1 {source} {port}\r\n\
         GET /healthz/ready HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n"
    );
    socket.write_all(request.as_bytes())?;

    let mut headers = [0; 8192];
    let mut used = 0;
    while used < headers.len() {
        socket.set_read_timeout(Some(deadline.saturating_duration_since(Instant::now())))?;
        let n = socket.read(&mut headers[used..])?;
        if n == 0 {
            break;
        }
        let start = used.saturating_sub(3);
        used += n;
        if headers[start..used].windows(4).any(|s| s == b"\r\n\r\n") {
            return Ok(
                headers.starts_with(b"HTTP/1.1 200 ") || headers.starts_with(b"HTTP/1.0 200 ")
            );
        }
    }
    Ok(false)
}

fn main() -> ExitCode {
    let value = env::var("STALWART_HTTP_PORT").unwrap_or_default();
    let value = if value.is_empty() { "8080" } else { &value };
    match value.parse::<u16>() {
        Ok(port) if port != 0 && !value.starts_with('+') && ready(port).unwrap_or(false) => {
            ExitCode::SUCCESS
        }
        _ => ExitCode::FAILURE,
    }
}
