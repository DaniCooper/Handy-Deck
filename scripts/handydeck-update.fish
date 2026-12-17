# Aktualisiert Handy-Deck aus dem GitHub-Repo und lädt nur das Plugin neu.
# OpenDeck läuft dabei weiter, es gehen keine ungespeicherten Änderungen verloren.
# Installation: cp scripts/handydeck-update.fish ~/.config/fish/functions/
function handydeck-update
    set repo ~/Projekte/Handy-Deck
    set plugins ~/.var/app/me.amankhanna.opendeck/config/opendeck/plugins
    set dir io.github.danicooper.handydeck.sdPlugin

    # Neueste Version holen (beim ersten Mal klonen)
    if test -d $repo/.git
        git -C $repo pull --ff-only; or return 1
    else
        gh repo clone DaniCooper/Handy-Deck $repo; or return 1
    end

    # Ist das Plugin verlinkt, ist es schon aktuell – sonst Dateien kopieren
    if not test -L $plugins/$dir
        rsync -a --delete $repo/$dir/ $plugins/$dir/; or return 1
    end

    # Läuft OpenDeck, nur das Plugin neu laden – sonst OpenDeck starten
    if flatpak ps --columns=application | string match -q me.amankhanna.opendeck
        flatpak run me.amankhanna.opendeck --reload-plugin $dir >/dev/null 2>&1
    else
        flatpak run me.amankhanna.opendeck >/dev/null 2>&1 &
        disown
    end

    echo "Handy-Deck ist aktuell:" (git -C $repo log -1 --format=%s)
end
