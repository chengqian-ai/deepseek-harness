/**
 * RYB theme skin plugin, host entry. Pure client-side skin plugin: the host
 * entry exists so the package can be mounted from cordis.yml / web-app bundle,
 * while the browser entry ships via exports["./client"].
 */

/** Host plugin body — no host-side behavior for this skin plugin. */
export function apply(): void {}
