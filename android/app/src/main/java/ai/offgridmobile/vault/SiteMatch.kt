package ai.offgridmobile.vault

import java.net.URI

/**
 * Which saved logins fit the site or app asking for one. The same rule as iOS
 * (ios/VaultAutofillCore/.../SiteMatch.swift); both run the shared cases in match-cases.json.
 *
 * - The same host (a leading `www.` ignored) is an exact match, ranked first.
 * - A host that is a subdomain of the other, on a dot boundary, is a related match.
 * - Anything else never matches: `notexample.com` is not `example.com`, and two `github.io` sites
 *   are not each other. An IP address matches only itself.
 *
 * Android adds one case iOS never sees: an app with no web domain (the Instagram app fills its own
 * login screen). Its package names the site in one of its parts (`com.instagram.android` →
 * `instagram`), so a login whose site's name is that part is a related match. A login saved from an
 * app keeps `androidapp://<package>` among its websites (the form Android password managers share),
 * which is an exact match for that app. Either is only a suggestion: nothing fills until the person
 * unlocks the vault and picks it.
 */
object SiteMatch {
    enum class Kind { RELATED, EXACT }

    /** The host of a saved URL or a requested site: lowercased, `www.` dropped. null when none. */
    fun host(text: String): String? {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return null
        val withScheme = if (trimmed.contains("://")) trimmed else "https://$trimmed"
        val uri = try {
            URI(withScheme)
        } catch (_: Exception) {
            return null
        }
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "https" && scheme != "http") return null
        var host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        if (host.startsWith("[") && host.endsWith("]")) host = host.substring(1, host.length - 1)
        host = host.removeSuffix(".").removePrefix("www.")
        return host.takeIf { it.contains('.') || it == "localhost" }
    }

    fun match(saved: String, requested: String): Kind? {
        val a = host(saved) ?: return null
        val b = host(requested) ?: return null
        if (a == b) return Kind.EXACT
        if (isIpAddress(a) || isIpAddress(b)) return null
        if (a.endsWith(".$b") || b.endsWith(".$a")) return Kind.RELATED
        return null
    }

    /** The best match of any of the login's URLs against any requested site. */
    fun best(urls: List<String>, requested: List<String>): Kind? =
        urls.flatMap { url -> requested.mapNotNull { match(url, it) } }.maxOrNull()

    /** Parts of a package that are never a site's name. */
    private val GENERIC = setOf(
        "com", "org", "net", "io", "co", "app", "apps", "android", "mobile", "client", "lite",
        "www", "free", "pro", "beta", "debug", "release", "main",
    )

    const val APP_SCHEME = "androidapp://"

    /** The website a login saved from an app keeps: `androidapp://com.instagram.android`. */
    fun appUrl(packageName: String): String = APP_SCHEME + packageName.lowercase()

    /**
     * An app asking with no web domain: exact when the login was saved from that app, related when a
     * saved site's name appears in its package.
     */
    fun matchApp(saved: String, packageName: String): Kind? {
        val pkg = packageName.trim().lowercase()
        if (pkg.isEmpty()) return null
        if (saved.trim().lowercase().removeSuffix("/") == appUrl(pkg)) return Kind.EXACT
        val host = host(saved) ?: return null
        if (isIpAddress(host)) return null
        val name = siteName(host) ?: return null
        return if (pkg.split('.').any { it.length >= 3 && it !in GENERIC && it == name }) Kind.RELATED else null
    }

    fun matchesApp(saved: String, packageName: String): Boolean = matchApp(saved, packageName) != null

    /** The best match of any of the login's URLs against an app. */
    fun bestForApp(urls: List<String>, packageName: String): Kind? =
        urls.mapNotNull { matchApp(it, packageName) }.maxOrNull()

    /** `instagram` for `instagram.com` and `login.instagram.com`; `bbc` for `bbc.co.uk`. */
    internal fun siteName(host: String): String? {
        val labels = host.split('.')
        if (labels.size < 2) return null
        val second = labels[labels.size - 2]
        // A two-part suffix such as co.uk or com.au: the name is one label further left.
        val name = if (labels.size >= 3 && second.length <= 3 && labels.last().length == 2) labels[labels.size - 3] else second
        return name.takeIf { it.isNotEmpty() }
    }

    internal fun isIpAddress(host: String): Boolean {
        if (host.contains(':')) return true
        val parts = host.split('.')
        return parts.size == 4 && parts.all { part -> part.toIntOrNull()?.let { it in 0..255 && part == it.toString() } == true }
    }
}
