// ============================================================
// http_stream.rs — 渲染层的流式 HTTP 代理（Tauri Channel）
//
// 用途：个别 OpenAI 兼容供应商（例如 weilaiapi.xyz）没有返回 CORS 头，
// WebView 直接 fetch 会失败，但它们的聊天端点又是 SSE。普通 `http_post`
// 会等完整响应并且有 30s 总超时，不能承载流式聊天。
//
// 设计边界：
// - 只负责把一次 HTTP 请求的响应头/响应字节流送回页面，不解析业务、不保存凭据；
// - 请求头由页面显式传入（含 Authorization），本模块不把它写进日志或错误消息；
// - 用 Tauri Channel 传事件，页面关闭后 send 失败会结束请求；
// - 支持页面取消：每个请求有 requestId，取消时通知读取循环停止并丢弃响应流。
// ============================================================

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use futures_util::StreamExt;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::State;
use tokio::sync::watch;

/// 每个在飞流式请求的取消通道。`send(true)` 会通知读取循环尽快结束。
#[derive(Default)]
pub struct HttpStreamState {
    sessions: Mutex<HashMap<String, watch::Sender<bool>>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpStreamEvent {
    /// "start"（含 status/headers）或 "chunk"（含 base64 data）
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headers: Option<HashMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
}

fn validate_stream_url(raw: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw).map_err(|e| format!("HTTP 流代理：URL 不合法：{e}"))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("HTTP 流代理只支持 http(s)".to_string());
    }
    if url.host_str().map_or(true, str::is_empty) {
        return Err("HTTP 流代理：URL 缺少主机名".to_string());
    }
    Ok(url)
}

fn response_headers(response: &reqwest::Response) -> HashMap<String, String> {
    let mut headers = HashMap::new();
    for (name, value) in response.headers().iter() {
        if let Ok(text) = value.to_str() {
            headers.insert(name.as_str().to_string(), text.to_string());
        }
    }
    headers
}

fn start_event(status: u16, headers: HashMap<String, String>) -> HttpStreamEvent {
    HttpStreamEvent {
        kind: "start".to_string(),
        status: Some(status),
        headers: Some(headers),
        data: None,
    }
}

fn chunk_event(bytes: &[u8]) -> HttpStreamEvent {
    HttpStreamEvent {
        kind: "chunk".to_string(),
        status: None,
        headers: None,
        data: Some(BASE64.encode(bytes)),
    }
}

async fn run_stream(
    url: &str,
    method: &str,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    on_event: Channel<HttpStreamEvent>,
    mut cancelled: watch::Receiver<bool>,
) -> Result<(), String> {
    let parsed = validate_stream_url(url)?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP 流代理：构造客户端失败：{e}"))?;
    let verb = reqwest::Method::from_bytes(method.as_bytes())
        .map_err(|e| format!("HTTP 流代理：方法不合法：{e}"))?;
    let mut request = client.request(verb, parsed);
    if let Some(headers) = headers {
        for (name, value) in headers {
            request = request.header(&name, &value);
        }
    }
    if let Some(body) = body {
        request = request.body(body);
    }

    let response = tokio::select! {
        changed = cancelled.changed() => {
            // 页面取消，或取消通道被丢弃：两种都代表这次请求不用再等。
            let _ = changed;
            return Ok(());
        }
        sent = request.send() => sent.map_err(|e| format!("HTTP 流代理：请求失败：{e}"))?,
    };
    let status = response.status().as_u16();
    let resp_headers = response_headers(&response);
    on_event
        .send(start_event(status, resp_headers))
        .map_err(|e| format!("HTTP 流代理：页面已断开：{e}"))?;

    let mut stream = response.bytes_stream();
    loop {
        tokio::select! {
            changed = cancelled.changed() => {
                let _ = changed;
                break;
            }
            next = stream.next() => {
                match next {
                    Some(Ok(bytes)) => {
                        on_event
                            .send(chunk_event(&bytes))
                            .map_err(|e| format!("HTTP 流代理：页面已断开：{e}"))?;
                    }
                    Some(Err(e)) => return Err(format!("HTTP 流代理：响应读取失败：{e}")),
                    None => break,
                }
            }
        }
    }
    Ok(())
}

/// 发起一次流式 HTTP 请求。`onEvent` 先收到 start，再按到达顺序收到 base64 的 chunk。
/// 请求/读取失败会让此命令返回 Err（页面会把它转成流错误）。
#[tauri::command]
pub async fn http_stream(
    request_id: String,
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    on_event: Channel<HttpStreamEvent>,
    state: State<'_, HttpStreamState>,
) -> Result<(), String> {
    let (tx, rx) = watch::channel(false);
    {
        let mut sessions = state
            .sessions
            .lock()
            .map_err(|_| "HTTP 流代理：会话表锁失效".to_string())?;
        sessions.insert(request_id.clone(), tx);
    }
    let result = run_stream(
        &url,
        method.as_deref().unwrap_or("POST"),
        headers,
        body,
        on_event,
        rx,
    )
    .await;
    if let Ok(mut sessions) = state.sessions.lock() {
        sessions.remove(&request_id);
    }
    result
}

/// 取消一次在飞请求（幂等）。返回是否找到了该请求。
#[tauri::command]
pub fn http_stream_cancel(request_id: String, state: State<'_, HttpStreamState>) -> bool {
    match state.sessions.lock() {
        Ok(mut sessions) => match sessions.remove(&request_id) {
            Some(tx) => {
                let _ = tx.send(true);
                true
            }
            None => false,
        },
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_url_validation_accepts_http_and_rejects_other_schemes() {
        assert!(validate_stream_url("https://weilaiapi.xyz/v1/chat/completions").is_ok());
        assert!(validate_stream_url("http://127.0.0.1:8080/v1").is_ok());
        assert!(validate_stream_url("file:///etc/passwd").is_err());
        assert!(validate_stream_url("not a url").is_err());
        assert!(validate_stream_url("http://:8080/v1").is_err());
    }

    #[test]
    fn events_serialize_start_and_chunk_shapes() {
        let start = serde_json::to_value(start_event(200, HashMap::new())).unwrap();
        assert_eq!(start["kind"], "start");
        assert_eq!(start["status"], 200);
        assert!(start.get("data").is_none());

        let chunk = serde_json::to_value(chunk_event(b"hi")).unwrap();
        assert_eq!(chunk["kind"], "chunk");
        assert_eq!(chunk["data"], "aGk=");
        assert!(chunk.get("status").is_none());
    }
}
