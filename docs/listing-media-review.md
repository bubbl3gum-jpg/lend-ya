# Review listing media in one tab

The launcher prepares Alice’s **Three-Person Camping Tent** with two views of the same synthetic tent and a two-second MP4. It uses a new disposable database each time. You can use your regular browser. The three-account testing panel stays closed.

## Start on Stephen’s Mac

Use Node 24, Docker Desktop with the existing `lend-ya-panel-mac` PostgreSQL container, and FFmpeg (`ffmpeg` and `ffprobe`). On a Mac with Homebrew, install missing video tools with `brew install ffmpeg`.

Clone the review branch into its own folder once:

```sh
git clone --single-branch --branch feature/stephen/uiux-media-integration https://github.com/bubbl3gum-jpg/lend-ya.git ~/lend-ya-media-review
cd ~/lend-ya-media-review
npm ci && npm run db:generate
```

For each review, run this from that folder. The port comes from the running container, so a Docker restart can change it.

```sh
cd ~/lend-ya-media-review
docker start lend-ya-panel-mac
docker exec lend-ya-panel-mac pg_isready -U p2p_user
```

Once PostgreSQL reports **accepting connections**, run:

```sh
db_port=$(docker port lend-ya-panel-mac 5432/tcp | awk -F: '/^127[.]0[.]0[.]1:/{print $NF; exit}')
test -n "$db_port" && MRT_TEST_BUNDLER=webpack MRT_TEST_DATABASE_URL="postgresql://p2p_user:p2p_password@127.0.0.1:$db_port/hustlen_test_media_$(date +%s)" npm run demo:listing-media
```

Open the **Local** address printed by Next in one tab. The printed `/listings/…` path identifies the prepared tent. Under **Upload samples**, the launcher prints a folder with two still images and one video. In a Mac file picker, press **⌘⇧G** and paste that folder path.

## Walk the listing

1. **Owner.** Sign in as `alice@example.test` with the local demo password `LocalDev123!`. Open the prepared tent from Browse, choose **Edit listing**, remove one photo and add a sample photo from the folder. Keep at least one photo. Save and reload the listing to check your change. To try creation, open `/listings/new`, add the overview photo and optionally the clip, select a meeting station, and publish a separate listing. Copy its listing URL if you want to follow that item as the renter.
2. **Renter.** Log out, sign in as `bob@example.test` with the same demo password, and open the saved listing URL or the prepared tent. Enlarge a photo, close it and try the second view. Play the clip. On desktop, the booking form sits beside the gallery. In a narrow window, choose **Rental options** below the price to reach it. Enter future dates and choose an available meeting station. Submit only if you want to create an actual booking in this disposable workspace.
3. **Language and layout.** Use the language selector at the bottom of the listing detail page to switch between English and 繁體中文, then narrow the same window. Check that media controls, price and booking entry stay reachable. Listing titles and descriptions are owner input. The quotation and station workflows still use their existing English operational copy.

When finished, press **Ctrl-C** in the launching terminal. Wait for the message confirming that the launcher removed its owned database. The verified Linux run printed that confirmation and npm returned exit code 1 after the interrupt. Unsaved edits and bookings from this run are disposable. The printed sample files remain in the checkout’s ignored `.test-artifacts` directory.

One-tab Chrome on Linux supports automated checks. Native Safari playback, macOS file picking, physical-device rendering and both founders’ visual review require hands-on acceptance.

[Integration checks and screenshots](design/uiux-media-integration/VERIFICATION.md)
