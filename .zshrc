# >>> local Freehand / Herdr >>>
# Use the local status adapter only in interactive Herdr shells.
if [ "${HERDR_ENV:-}" = 1 ] && [ -x "$HOME/.local/bin/freehand-herdr" ]; then
  case $- in
  *i*) alias freehand='"$HOME/.local/bin/freehand-herdr"' ;;
  esac
fi
# <<< local Freehand / Herdr <<<
