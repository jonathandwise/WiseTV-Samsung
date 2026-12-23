# Putting WiseTV on your Samsung TV

Samsung only lets apps from outside its own store onto a TV after a one-time setup. You do this once per TV; after that WiseTV
updates itself. Allow about 15 minutes.

**You need**

- A Samsung TV from 2018 or newer
- A Windows PC, a Mac or an Android phone on the same network as the TV
- A free Samsung account (Samsung wants to know who installs apps this way)
- Your playlist's login, or a WiseTV backup file

## 1. Get the two files

1. **WiseTV:** download `WiseTV-Samsung-….wgt` from the [latest release](https://github.com/jonathandwise/WiseTV-Samsung/releases/latest).
2. **The installer:** Apps2Samsung, a free open-source program from [github.com/Apps2Samsung/Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung#get-it).
   It isn't made by us or by Samsung. On Windows, download the file ending in `-win-x64.zip`, unpack it and start Apps2Samsung. Windows may warn
   that it doesn't know the program; if Windows' Smart App Control blocks it completely, use a Mac or an Android phone, or read the [installer's FAQ](https://github.com/Apps2Samsung/Apps2Samsung/wiki/FAQ).

## 2. Turn on Developer Mode on the TV

1. On the TV, press **Home** and open **Apps**. (On 2025 and newer TVs, also open **App Settings** there.)
2. Type **1 2 3 4 5**. On a remote without numbers, press the **123** button and use the numbers on the screen.
3. In the window that opens, switch **Developer Mode** to **On**.
4. At **Host PC IP**, enter the address of the computer (or phone) you install from. On Windows: Settings › Network & internet › Wi-Fi or Ethernet ›
   properties, the line **IPv4 address**, something like 192.168.1.20. Then choose **OK**.
5. **Restart the TV:** hold the remote's power button until the Samsung logo appears. Just switching it off and on isn't enough.

## 3. Install WiseTV

1. In Apps2Samsung, choose your TV. If it isn't ready yet, the program says what's missing.
2. Choose **Install a file…** and pick the `.wgt` file.
3. The first time, a Samsung page opens to sign in. That makes a certificate for your TV, which the program keeps for next time.
4. When it's done, WiseTV is under **Apps** on the TV. To put it on the home screen, use the settings (the gear) in Apps; where exactly differs per model year.

## 4. Add your playlist

WiseTV shows a code. Scan it with a phone on the same Wi-Fi, fill in your playlist and press **Add playlist**; the TV goes on by itself.
You can also type it with the remote, or choose **Restore a backup** if you use WiseTV on another device.

If your provider allows one connection, stop watching on your other devices first.

## When something isn't right

| What you see | What to do |
|---|---|
| The installer can't find the TV | The TV must be on, on the same network, with Developer Mode on and the PC's address at Host PC IP. If the PC's address has changed, enter the new one and restart the TV. A VPN on the PC gets in the way. |
| "Author certificate not match" | WiseTV was installed from another computer before. Remove it from the TV first (this also removes its playlists; make a backup in WiseTV beforehand). |
| A channel doesn't start | Settings › Live stream format: try the other one. |
| The phone can't open the page | The phone must be on the same network as the TV, not on mobile data or a guest network. |
| "Needs to be installed again" with an update | A few updates change parts WiseTV can't replace by itself. Do step 3 again with the new file. Your playlists and favorites stay. |
| Anything else | Settings › Log shows what WiseTV did. To read it on a phone or PC: Settings › Back up and restore, open the page, enter the PIN, choose "See this TV's log". |

Keep Apps2Samsung and its certificate (it can back them up): installing WiseTV again later over the old copy only works with the same certificate.
