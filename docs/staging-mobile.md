# Install Hustlen’ on a phone

Open **Explore → Install Hustlen’** on a phone, use the link at the bottom of Home, or visit [the installation page](https://lendya-staging.up.railway.app/install). On a computer the installation page shows a QR code for the same address. The code contains no login information.

- **Android** — Open in Chrome, tap ⋮, choose **Add to Home screen → Install**, and confirm. If Chrome offers **Create shortcut** only, the shortcut may open a regular browser tab.
- **iPhone or iPad** — In Safari, tap **Install on iPhone** (or **Install on iPad**) in Explore or at the bottom of Home to open the [illustrated steps](https://lendya-staging.up.railway.app/install#iphone). Tap **Share → Add to Home Screen**, enable **Open as Web App** if shown, and tap **Add**. If Share is hidden, tap **…** first. If Add to Home Screen is missing, scroll to **Edit Actions**. Inside another app, use **Copy link for Safari** and paste the link into Safari.

The iPhone button opens instructions because websites cannot trigger the iOS install prompt. When opened from the installed icon, Hustlen’ hides the install links and sends any saved installation page back to the marketplace.

Launch the forest-green H icon. Keep the tester credentials handy for the invitation screen. The app may need a fresh sign-in or new permission prompts on that device. Use your existing marketplace account. Installation creates no new account, wallet or database.

## Scope and checks

The installation is an online web app. No store account, native build, push service, offline cache or additional Railway service is involved. The manifest uses a stable same-origin start URL, even if installation starts on a private or temporary link. Keep the explicit credentialed manifest link in the root layout. The staging invitation also protects the icons and manifest.

Run `node --import tsx --test tests/staging-ingress.test.ts tests/localization.test.ts` for manifest, icons, access control and translation checks. Verify the build under HTTPS with a normal browser profile. Confirm access is challenged before loading the app and Chrome can read the manifest after sign-in. Check both sets of instructions and both languages.

On real devices, launch from the home screen, open an existing rental, open the keyboard in Inbox, then check camera, QR scanning and GPS permissions on a test handoff. Confirm sign-out still protects private pages after relaunch. Browser and OS versions can affect installation and permission prompts.
