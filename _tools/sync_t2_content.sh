# sync t2 runtime content + map specs to production. One-time heavy upload
# (~230MB); after this, incremental updates are small. Excludes dif/ (source
# material) and q3tex (broken-family textures, unused).
set -e
KEY="${FPS_SSH_KEY:-$HOME/.ssh/oci_anabatic}"
HOST="${FPS_DEPLOY_HOST:-opc@92.5.61.55}"
RDIR=kribes
cd "$(dirname "$0")/.."
echo "sync: packing t2 runtime content..."
tar -czf /tmp/kribes_t2sync.tgz   --exclude='maps/t2/dif'   --exclude='maps/t2/q3tex'   --exclude='*/sky_orig'   --exclude='*/fill_orig'   --exclude='*/bake_orig'   maps/t2 maps/*.json
ls -la /tmp/kribes_t2sync.tgz | awk '{print "sync: payload " $5/1048576 " MB"}'
echo "sync: uploading (this is the long part)..."
scp -i "$KEY" /tmp/kribes_t2sync.tgz "$HOST:/tmp/"
ssh -i "$KEY" "$HOST" "cd ~/$RDIR && tar -xzf /tmp/kribes_t2sync.tgz && echo sync: extracted && ls maps/t2 | wc -l"
echo "sync: done"
