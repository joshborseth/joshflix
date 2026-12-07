//! A TV store syncs with the server over HTTP, both ways, without its
//! Real-Debrid key leaving the device.

use std::net::SocketAddr;

use joshflix_core::http::Http;
use joshflix_core::release::ReleaseInfo;
use joshflix_core::sources::Source;
use joshflix_core::store::{LastSource, LibraryItem, Progress, Store};
use joshflix_core::sync::SyncClient;
use joshflix_core::{MediaKind, VideoRef};
use joshflix_web::{AppState, Config, sync_router};

const TOKEN: &str = "test-token-test-token-test-token";

fn progress(video: VideoRef, pos: f64, source: Option<Source>) -> Progress {
    Progress {
        video,
        name: "Movie".into(),
        episode_title: None,
        poster: None,
        background: None,
        thumbnail: None,
        logo: None,
        position_secs: pos,
        duration_secs: 6000.0,
        updated_at: 0,
        up_next: false,
        last_source: source.map(|stream| LastSource { stream }),
        hidden: false,
        marked_from: None,
        queued: None,
        queued_prev_at: None,
        marked_prev_at: None,
        marked_earlier: Vec::new(),
        marked_at: None,
        marked_was_up_next: false,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn tv_and_server_share_progress_and_my_list() {
    let dir = std::env::temp_dir().join(format!("joshflix-web-sync-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut config = Config::new(dir.join("server"), dir.join("dist"));
    config.sync_token = Some(TOKEN.into());
    let state = AppState::new(config).unwrap();
    state.store().update_settings(|s| s.rd_api_key = Some("SERVERKEY".into())).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(axum::serve(listener, sync_router(state.clone()).into_make_service_with_connect_info::<SocketAddr>()).into_future());

    let tv = Store::open(&dir.join("tv.redb")).unwrap();
    let tv_config = joshflix_core::comet::config_segment("TVKEY");
    let source = Source {
        info_hash: "a".repeat(40),
        file_idx: None,
        filename: None,
        binge_group: None,
        trackers: vec![],
        cached: true,
        playback_url: Some(format!("https://comet.example/playback/{tv_config}/xyz")),
        release: ReleaseInfo::default(),
    };
    let movie = VideoRef::movie("tt0000001");
    tv.save_progress(progress(movie.clone(), 1200.0, Some(source))).unwrap();
    tv.add_to_library(LibraryItem {
        id: "tt0000002".into(),
        kind: MediaKind::Movie,
        name: "Saved".into(),
        poster: None,
        background: None,
        logo: None,
        release_info: None,
        added_at: 0,
    })
    .unwrap();
    tv.set_recent_searches(vec!["dune".into()]).unwrap();

    let http = Http::new().unwrap();
    let client = SyncClient::new(http.clone(), format!("http://{addr}"), TOKEN);
    let outcome = client.sync(&tv, Some("TVKEY")).await.unwrap();
    assert_eq!((outcome.sent, outcome.applied), (3, 0));

    // The server has it all, with its own key in the Comet link.
    let server = state.store();
    let saved = server.progress(&movie).unwrap().unwrap();
    assert_eq!(saved.position_secs, 1200.0);
    let url = saved.last_source.unwrap().stream.playback_url.unwrap();
    assert!(url.contains(&joshflix_core::comet::config_segment("SERVERKEY")) && !url.contains(&tv_config));
    assert!(server.in_library("tt0000002").unwrap());
    assert_eq!(server.settings().unwrap().recent_searches, ["dune"]);

    // The web app moves on; the TV catches up and sends nothing back.
    std::thread::sleep(std::time::Duration::from_millis(5));
    server.save_progress(progress(movie.clone(), 3000.0, None)).unwrap();
    server.remove_from_library("tt0000002").unwrap();
    let outcome = client.sync(&tv, Some("TVKEY")).await.unwrap();
    assert_eq!((outcome.sent, outcome.applied), (0, 2));
    assert_eq!(tv.progress(&movie).unwrap().unwrap().position_secs, 3000.0);
    assert!(!tv.in_library("tt0000002").unwrap());
    assert_eq!(client.sync(&tv, Some("TVKEY")).await.unwrap(), Default::default());

    // A wrong token is refused.
    let bad = SyncClient::new(http, format!("http://{addr}"), "wrong-token-wrong-token-wrong");
    assert!(bad.sync(&tv, None).await.is_err());
    std::fs::remove_dir_all(&dir).unwrap();
}
