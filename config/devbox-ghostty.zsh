# Add Ghostty resize markers around the generated prompt, without changing its segments.
[[ ${TERM_PROGRAM:-} == ghostty && -t 1 ]] && (( $+functions[_p9k_set_prompt] )) || return 0
(( $+functions[_devbox_original_p9k_prompt] )) && return 0

typeset -gi _devbox_active=1
typeset -gi _devbox_cached_width=0
typeset -g _devbox_frame_cache=''
typeset -g _devbox_prompt_mark=$'%{\e]133;A;redraw=1;cl=line\a%}'
typeset -g _devbox_prompt_line=$'\n%{\e]133;P;k=s\a%}'
typeset -g _devbox_prompt_end=$'%{\e]133;B\a%}'
typeset -gi _devbox_wrap=0
typeset -g _devbox_wrap_mark=
typeset -g _devbox_frame_expansion='${$((_devbox_frame_for_prompt()))+}${_devbox_wrap_mark}${_devbox_frame_cache}'

_devbox_frame_for_prompt() {
  local -i width=$COLUMNS
  if [[ -n ${BUFFER:-} ]]; then
    _devbox_wrap=1
    _devbox_wrap_mark=$'%{\e[?7h%}'
  else
    _devbox_wrap=0
    _devbox_wrap_mark=$'%{\e[?7l%}'
  fi
  if (( _devbox_active && _devbox_cached_width != width )); then
    _devbox_frame_cache=$(zsh -f "$HOME/.config/devbox-banner.sh" "$width" "${USERNAME:-$USER}" prompt)
    _devbox_frame_cache=${_devbox_frame_cache//$'\n'/$_devbox_prompt_line}$_devbox_prompt_line
    _devbox_cached_width=$width
  fi
  return 0
}
functions -M _devbox_frame_for_prompt 0

functions -c _p9k_set_prompt _devbox_original_p9k_prompt
_p9k_set_prompt() {
  _devbox_original_p9k_prompt "$@"
  local transient=$_p9k_transient_prompt
  if (( _devbox_active )); then
    PROMPT=$_devbox_frame_expansion$PROMPT
    if [[ -n $transient && $transient != *$_devbox_frame_expansion* ]]; then
      _p9k_transient_prompt=$_devbox_prompt_mark$_devbox_frame_expansion$transient$_devbox_prompt_end
    fi
  fi
  PROMPT=$_devbox_prompt_mark$PROMPT$_devbox_prompt_end
}

_devbox_retire_frame() {
  _devbox_active=0
  print -nr -- $'\e[?7h'
  if [[ $_p9k_transient_prompt == *$_devbox_frame_expansion* ]]; then
    _p9k_transient_prompt=${_p9k_transient_prompt/$_devbox_frame_expansion/}
  fi
  _devbox_frame_cache=''
  _devbox_wrap_mark=''
  add-zsh-hook -d preexec _devbox_retire_frame
  add-zsh-hook -d zshexit _devbox_restore_wrap
  return 0
}
_devbox_input_wrap() {
  (( _devbox_active )) || return 0
  if [[ -n $BUFFER ]] && (( ! _devbox_wrap )); then
    print -nr -- $'\e[?7h'
    _devbox_wrap=1
  elif [[ -z $BUFFER ]] && (( _devbox_wrap )); then
    print -nr -- $'\e[?7l'
    _devbox_wrap=0
  fi
  return 0
}
autoload -Uz add-zsh-hook add-zle-hook-widget
add-zle-hook-widget line-pre-redraw _devbox_input_wrap
add-zsh-hook preexec _devbox_retire_frame

_devbox_restore_wrap() {
  (( ! _devbox_active )) || print -nr -- $'\e[?7h'
  return 0
}
add-zsh-hook zshexit _devbox_restore_wrap
