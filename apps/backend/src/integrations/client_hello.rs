//! Reads the first TLS flight of a client under test, to prove which key exchange it offers.
// Test support: a setup failure aborts the test, which is what a panic is for here.
#![allow(clippy::unwrap_used, clippy::panic)]

use std::future::Future;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

/// The type of the ClientHello extension that holds the key shares; two lengths of two bytes follow it.
const KEY_SHARE_EXTENSION: [u8; 2] = [0x00, 0x33];
/// How a key share for X25519MLKEM768 (4588) starts: the group and its 1216-byte length.
const HYBRID_KEY_SHARE: [u8; 4] = [0x11, 0xec, 0x04, 0xc0];
/// What a PostgreSQL client sends before TLS; the server's `S` accepts it.
const POSTGRES_SSL_REQUEST: [u8; 8] = [0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f];

/// Whether the client that `connect` starts on the given local port sends a hybrid key share before any other.
pub async fn sends_hybrid_key_share<F: Future>(connect: impl FnOnce(u16) -> F) -> bool {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let hello = async {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut start = [0; 5];
        socket.read_exact(&mut start).await.unwrap();
        if start == POSTGRES_SSL_REQUEST[..5] {
            let mut rest = [0; 3];
            socket.read_exact(&mut rest).await.unwrap();
            assert_eq!(rest, POSTGRES_SSL_REQUEST[5..]);
            socket.write_all(b"S").await.unwrap();
            socket.read_exact(&mut start).await.unwrap();
        }
        assert_eq!(start[0], 0x16, "not a TLS handshake record");
        let mut record = vec![0; usize::from(u16::from_be_bytes([start[3], start[4]]))];
        socket.read_exact(&mut record).await.unwrap();
        record
            .windows(10)
            .any(|bytes| bytes[..2] == KEY_SHARE_EXTENSION && bytes[6..] == HYBRID_KEY_SHARE)
    };
    tokio::select! {
        hybrid = hello => hybrid,
        _ = connect(port) => panic!("the client gave up before its TLS handshake"),
        () = tokio::time::sleep(Duration::from_secs(10)) => panic!("no TLS handshake within 10 s"),
    }
}
