#!/bin/bash
# Scores several branches one after another on the same scenes: queue.sh label=root ...
cd "$(dirname "$0")"
for spec in "$@"; do
  label=${spec%%=*}; root=${spec#*=}
  echo "$(date +%H:%M) start $label ($root) ${TRAIN_SERVER:-server}" >> queue.log
  CF_ROOT=$root stdbuf -oL node run.js --sets ${TRAIN_SETS:-train,holdout,safety} --runs 3 --bots 8 --label $label 2>&1 | grep -v -i deprecat > $label.out
  echo "$(date +%H:%M) end $label: $(grep -E '^(train|holdout|safety|cross|base) ' $label.out | tr '\n' ' ')" >> queue.log
done
