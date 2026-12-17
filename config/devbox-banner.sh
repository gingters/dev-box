#!/usr/bin/env zsh
emulate -L zsh

# The artwork uses single-cell Unicode box-drawing and block characters.
[[ ${#${:-╔}} == 1 ]] || export LC_ALL=C.UTF-8

typeset -a brain=(
    '      ___     ___'
    '   .-'"'"'   '"'"'-.-'"'"'   '"'"'-.'
    '  / o--+   |   +--o \'
    ' /     |   |   |     \'
    '|  +---+   |   +---+  |'
    '|  |   o   |   o   |  |'
    '|  o   |   |   |   o  |'
    '|    +-+   |   +-+    |'
    ' \   |     |     |   /'
    '  \  +--o  |  o--+  /'
    '   '"'"'-.___.'"'"' '"'"'.___.-'"'"''
)

# Pagga lettering by Sam Hocevar with transparent glyph backgrounds (3 rows per glyph).
typeset -A pagga=(
    A '█▀█|█▀█|▀ ▀'
    B '█▀▄|█▀▄|▀▀ '
    C '█▀▀|█  |▀▀▀'
    D '█▀▄|█ █|▀▀ '
    E '█▀▀|█▀▀|▀▀▀'
    F '█▀▀|█▀▀|▀  '
    G '█▀▀|█ █|▀▀▀'
    H '█ █|█▀█|▀ ▀'
    I '█|█|▀'
    J '  █|  █|▀▀ '
    K '█ █|█▀▄|▀ ▀'
    L '█  |█  |▀▀▀'
    M '█▄█|█ █|▀ ▀'
    N '█▀█|█ █|▀ ▀'
    O '█▀█|█ █|▀▀▀'
    P '█▀█|█▀▀|▀  '
    Q '█▀█|█▄█|  ▀'
    R '█▀▄|█▀▄|▀ ▀'
    S '█▀▀|▀▀█|▀▀▀'
    T '▀█▀| █ | ▀ '
    U '█ █|█ █|▀▀▀'
    V '█ █|█ █| ▀ '
    W '█ █|█▄█|▀ ▀'
    X '█ █|▄▀▄|▀ ▀'
    Y '█ █| █ | ▀ '
    Z '▀▀█| █ |▀▀▀'
    0 '█▀█|█ █|▀▀▀'
    1 '▄█ | █ |▀▀▀'
    2 '▀▀█|█▀▀|▀▀▀'
    3 '▀▀█| ▀█|▀▀▀'
    4 '█ █|▀▀█|  ▀'
    5 '█▀▀|▀▀█|▀▀▀'
    6 '█▀▀|█▀█|▀▀▀'
    7 '▀▀█|  █|  ▀'
    8 '█▀█|█▀█|▀▀▀'
    9 '█▀█|▀▀█|▀▀▀'
    - '   |▀▀▀|   '
    _ '   |   |▀▀▀'
    . ' | |▀'
    : '▄|▄| '
    ' ' '  |  |  '
)

# Future lettering by Sam Hocevar. Each entry holds three rows.
typeset -A future=(
    A '┏━┓|┣━┫|╹ ╹'
    B '┏┓ |┣┻┓|┗━┛'
    C '┏━╸|┃  |┗━╸'
    D '╺┳┓| ┃┃|╺┻┛'
    E '┏━╸|┣╸ |┗━╸'
    F '┏━╸|┣╸ |╹  '
    G '┏━╸|┃╺┓|┗━┛'
    H '╻ ╻|┣━┫|╹ ╹'
    I '╻|┃|╹'
    J ' ┏┓|  ┃|┗━┛'
    K '╻┏ |┣┻┓|╹ ╹'
    L '╻  |┃  |┗━╸'
    M '┏┳┓|┃┃┃|╹ ╹'
    N '┏┓╻|┃┗┫|╹ ╹'
    O '┏━┓|┃ ┃|┗━┛'
    P '┏━┓|┣━┛|╹  '
    Q '┏━┓|┃┓┃|┗┻┛'
    R '┏━┓|┣┳┛|╹┗╸'
    S '┏━┓|┗━┓|┗━┛'
    T '╺┳╸| ┃ | ╹ '
    U '╻ ╻|┃ ┃|┗━┛'
    V '╻ ╻|┃┏┛|┗┛ '
    W '╻ ╻|┃╻┃|┗┻┛'
    X '╻ ╻|┏╋┛|╹ ╹'
    Y '╻ ╻|┗┳┛| ╹ '
    Z '╺━┓|┏━┛|┗━╸'
    0 '┏━┓|┃┃┃|┗━┛'
    1 '╺┓ | ┃ |╺┻╸'
    2 '┏━┓|┏━┛|┗━╸'
    3 '┏━┓|╺━┫|┗━┛'
    4 '╻ ╻|┗━┫|  ╹'
    5 '┏━╸|┗━┓|┗━┛'
    6 '┏━╸|┣━┓|┗━┛'
    7 '┏━┓|  ┃|  ╹'
    8 '┏━┓|┣━┫|┗━┛'
    9 '┏━┓|┗━┫|┗━┛'
    . ' | |╹'
    - '   |╺━╸|   '
    _ '   |   |╺━╸'
    ' ' ' | | '
)

typeset -i columns=${1:-80}
typeset -i last_column=$(( columns - 1 ))
typeset login_name=${2:-${USERNAME:-$USER}}
typeset host_label=${DEVBOX_HOST:-${HOST%%.*}}
typeset -a title welcome
typeset -A cells roles
typeset -A colors=(
    frame   $'\e[22;38;2;121;184;157m'
    main    $'\e[1;38;2;171;247;197m'
    shadow  $'\e[1;38;2;12;33;27m'
    welcome $'\e[22;38;2;213;244;180m'
    status  $'\e[22;38;2;194;219;201m'
)
typeset background=$'\e[48;2;35;66;56m' reset_color=$'\e[0m'
typeset -i prompt_mode=0
typeset line_end=$'\r\n'
if [[ ${3:-} == prompt ]]; then
    prompt_mode=1
    line_end=$'\n'
    for role in ${(k)colors}; do colors[$role]="%{${colors[$role]}%}"; done
    background="%{$background%}"
    reset_color="%{$reset_color%}"
fi

render_pagga() {
    local phrase="${(U)1}" glyph sep=''
    local -a parts
    local -i index row
    title=('' '' '')
    for (( index = 1; index <= ${#phrase}; index++ )); do
        glyph=${pagga[${phrase[index]}]}
        if [[ -z $glyph ]]; then
            title=("$1")
            return
        fi
        parts=( "${(@s:|:)glyph}" )
        for row in 1 2 3; do
            title[row]+="${sep}${parts[row]}"
        done
        sep=' '
    done
}

format_welcome() {
    local phrase="WELCOME ${(U)login_name}" glyph
    local -a parts
    local -i index row
    welcome=('' '' '')
    for (( index = 1; index <= ${#phrase}; index++ )); do
        glyph=${future[${phrase[index]}]}
        if [[ -z $glyph ]]; then
            welcome=("Welcome $login_name")
            return
        fi
        parts=( "${(@s:|:)glyph}" )
        for row in 1 2 3; do
            welcome[row]+=${parts[row]}
        done
    done
}

network_addresses() {
    if command -v ip >/dev/null 2>&1; then
        ip -o addr show scope global 2>/dev/null | awk '
            $3 == "inet" {
                split($4, a, "/")
                if (a[1] !~ /^127\./) {
                    ++count
                    address[count] = a[1]
                    device[count] = $2
                }
            }
            $3 == "inet6" {
                has_ipv6[$2] = 1
            }
            END {
                for (i = 1; i <= count; i++) {
                    printf "%s%s\n", address[i], (has_ipv6[device[i]] ? " + v6" : "")
                }
            }
        '
    elif [[ -x /sbin/ifconfig ]]; then
        /sbin/ifconfig -a 2>/dev/null | awk '
            /^[^[:space:]]/ {
                interface = $1
                loopback = ($0 ~ /[<,]LOOPBACK[,>]/)
            }
            !loopback && $1 == "inet" && $2 !~ /^127\./ {
                ++count
                address[count] = $2
                device[count] = interface
            }
            !loopback && $1 == "inet6" {
                has_ipv6[interface] = 1
            }
            END {
                for (i = 1; i <= count; i++) {
                    printf "%s%s\n", address[i], (has_ipv6[device[i]] ? " + v6" : "")
                }
            }
        '
    fi
}

format_network_status() {
    local identity="$login_name@${host_label}" line network
    if [[ -n ${DEVBOX_MODE:-} ]]; then
        identity+=" [${DEVBOX_MODE}]"
    fi
    local -a addresses entries
    network=$(network_addresses)
    if [[ -n $network ]]; then
        addresses=("${(@f)network}")
    fi
    local -i available=$1 shown total=${#addresses}

    for (( shown = total; shown >= 0; shown-- )); do
        entries=("$identity")
        if (( shown > 0 )); then
            entries+=("${(@)addresses[1,shown]}")
        fi
        if (( shown < total )); then
            entries+=("+$(( total - shown )) IPv4")
        fi
        line=${(j: | :)entries}
        if (( ${#line} <= available )); then
            REPLY=$line
            return
        fi
    done
    REPLY=${identity[1,available]}
}

place() {
    local -i left=$1 row=$2 column index
    local role=$3 line character
    shift 3
    for line in "$@"; do
        for (( index = 1; index <= ${#line}; index++ )); do
            column=$(( left + index - 1 ))
            character=${line[index]}
            if (( column < last_column )) && [[ $character != ' ' ]]; then
                cells[$row,$column]=$character
                roles[$row,$column]=$role
            fi
        done
        (( row++ ))
    done
}

draw_frame() {
    local -i last_row=$1 row column
    local line role active char
    local right_top=╗ right_side=║ right_bottom=╝
    if (( prompt_mode )); then
        right_top='%{╗%}' right_side='%{║%}' right_bottom='%{╝%}'
    fi
    local rule=${(l:$(( columns - 2 ))::═:)}
    printf '%s%s╔%s%s%s%s' "$background" "$colors[frame]" "$rule" "$right_top" "$reset_color" "$line_end"
    for (( row = 1; row < last_row; row++ )); do
        line="$background${colors[frame]}║"
        active=frame
        for (( column = 1; column < last_column; column++ )); do
            role=${roles[$row,$column]:-$active}
            if [[ $role != $active ]]; then
                line+=${colors[$role]}
                active=$role
            fi
            char=${cells[$row,$column]:- }
            if (( prompt_mode )) && [[ $char == '%' ]]; then char='%%'; fi
            line+=$char
        done
        printf '%s%s%s%s%s' "$line" "$colors[frame]" "$right_side" "$reset_color" "$line_end"
    done
    printf '%s%s╚%s%s%s%s' "$background" "$colors[frame]" "$rule" "$right_bottom" "$reset_color" "$line_end"
}

if (( columns < 12 )); then
    exit 0
fi

# Heading: "DEVBOX <HOSTNAME>" in Pagga block lettering (graceful fallback on narrow terminals)
render_pagga "DEVBOX ${host_label}"
format_welcome

typeset -i brain_x=5 brain_y=1 text_x=35 title_y=2 welcome_y=7 status_y=11 last_row=13
if (( columns < 86 )); then
    brain_x=2
    text_x=27
fi
if (( columns < 76 )); then
    text_x=2
    title_y=14
    welcome_y=19
    status_y=23
    last_row=24
fi
typeset title_host_suffix=''
if (( ${#title[1]} + text_x + 1 >= last_column )); then
    render_pagga "DEVBOX"
    if (( ${#title[1]} + 3 + ${#host_label} + text_x + 1 < last_column )); then
        title_host_suffix="· ${host_label}"
    else
        title=("DevBox · ${host_label}")
    fi
fi
if (( ${#welcome[1]} + text_x > last_column )); then
    welcome=("Welcome $login_name")
fi

place $(( brain_x + 1 )) $(( brain_y + 1 )) shadow "${brain[@]}"
place $(( text_x + 1 )) $(( title_y + 1 )) shadow "${title[@]}"
place $brain_x $brain_y main "${brain[@]}"
place $text_x $title_y main "${title[@]}"
if [[ -n $title_host_suffix ]]; then
    place $(( text_x + ${#title[1]} + 2 )) $(( title_y + 1 )) main "$title_host_suffix"
fi
place $text_x $welcome_y welcome "${welcome[@]}"

format_network_status $(( last_column - 1 ))
if (( ${#REPLY} + text_x > last_column )); then
    place 1 $(( last_row - 1 )) status "$REPLY"
else
    place $text_x $status_y status "$REPLY"
fi

draw_frame $last_row
