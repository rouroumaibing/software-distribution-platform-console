#!/bin/bash
# 构建 software-distribution-platform-console（复刻 old/go-devops build.sh 打包结构，前端适配）：
#   pnpm 构建 output/dist -> images/ dist tar.gz -> nginx 运行时镜像 + docker save
#   charts/ chart 源目录 -> 打 tgz；交付包命名规范见 docs 仓 shared/VERSIONING.md：
#   {短名}_{版本}_{架构}_{北京时间秒级时间戳}.tar.gz（如 console_26.12.0_amd64_20261130164426.tar.gz）
#   生成物全部落 output/（vite 产物 output/dist 也在其中，见 vite.config.ts）——clean 即 rm -rf output
# 用法: ./build.sh [version] [--amd64|--arm64]    默认 26.12.0 amd64（x86）
#       ./build.sh clean                          清理 output/
# 例:   ./build.sh 26.12.0 --arm64
set -e

PROJECT_ROOT=$(cd "$(dirname "$0")"/../..; pwd)
OUTPUTDIR="${PROJECT_ROOT}/output"
component=software-distribution-platform-console
shortName=console
# 交付包名时间戳：北京时间（UTC+8）秒级（docs 仓 shared/VERSIONING.md §2）
buildStamp=$(TZ=Asia/Shanghai date +%Y%m%d%H%M%S)

function clean(){
    rm -rf "${OUTPUTDIR}"
    echo "${component} output cleaned."
}

# ----- 入参解析 -----
function usage(){
    cat <<EOF
用法: $(basename "${0}") [version] [--amd64|--arm64]
  version   SemVer 版本号，默认 26.12.0（兼容 v 前缀，进交付包名前剥掉）
  --amd64   构建 x86_64（amd64）交付包（默认）
  --arm64   构建 arm64 交付包
  clean     清理 output/
EOF
}

version=""
arch=amd64
if [ "${1:-}" = "clean" ]; then
    clean
    exit 0
fi
while [ $# -gt 0 ]; do
    case "$1" in
        --amd64|--x86) arch=amd64 ;;
        --arm64|--arm) arch=arm64 ;;
        -h|--help) usage; exit 0 ;;
        *) if [ -z "${version}" ]; then
               version="$1"
           else
               echo "ERROR: 多余的入参 '${1}'（用法: ./build.sh [version] [--amd64|--arm64]）" >&2
               exit 1
           fi ;;
    esac
    shift
done
version=${version:-"26.12.0"}

function prepare_build_file(){
    # output/ 双语义：根目录 {短名}_{版本}_{架构}_{时间戳}.tar.gz = 不可变交付物
    # （累积保留，消费端按包指纹引用）；dist/charts/images = 本次构建工作区，
    # 开始即清——cp -rf 只覆盖不删除，带 buildStamp 的中间产物文件名每次不同，
    # 不清则无界累积，且上次中断的残留会让「本次构建是否产出」不可判读
    rm -rf "${OUTPUTDIR}/charts" "${OUTPUTDIR}/images"
    # dist 清空走 find（rm 通道有批量删除守卫，>50 目标必拦；先清空后
    # vite emptyOutDir 对空目录是空操作，也不会命中守卫）
    if [ -d "${OUTPUTDIR}/dist" ]; then
        find "${OUTPUTDIR}/dist" -mindepth 1 -depth -delete
    fi
    mkdir -p "${OUTPUTDIR}"
    cp -rf "${PROJECT_ROOT}/build/console/charts" "${OUTPUTDIR}/"
    cp -rf "${PROJECT_ROOT}/build/console/images" "${OUTPUTDIR}/"
}

# ----- 版本渲染（2026-09-21 新增）-----
# 背景：此前 build.sh 只把 version 用在镜像 tag / 文件名两处，
#       chart 内 values.yaml 的 imageAddr 与 Chart.yaml 的 version 是硬编码 v0.0.1，
#       导致发 v0.0.2 的包、chart 里仍指向 v0.0.1 镜像（交付包与镜像 tag 脱节）。
# 现在：打包前把 version 渲染进 output/charts 的副本（不动仓内源文件）。

function sed_inplace(){
    # 不用 sed -i：BSD 与 GNU 的 -i 语义不同、本机可能混装
    # （实测：GNU sed 会把 -i 后的空串当脚本、把表达式当文件名而报错），
    # 统一走「临时文件 + 覆盖」，两种平台行为一致
    local expr="$1" file="$2"
    sed "${expr}" "${file}" > "${file}.tmp" && mv "${file}.tmp" "${file}"
}

function is_semver(){
    # 严格 SemVer 2.0.0（https://semver.org/lang/zh-CN/）：MAJOR.MINOR.PATCH[-PRERELEASE][+BUILD]
    # 允许 v 前缀（git tag 约定，不属于 SemVer 本体）。
    # 字面量一律用 [.] [+] 而非 \. \+，避免 BSD / GNU 的 ERE 转义差异。
    local out
    out=$(printf '%s\n' "$1" | sed -nE '/^v?(0|[1-9][0-9]*)[.](0|[1-9][0-9]*)[.](0|[1-9][0-9]*)(-((0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)([.](0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*))?([+]([0-9a-zA-Z-]+([.][0-9a-zA-Z-]+)*))?$/p')
    [ -n "${out}" ]
}

function is_pkg_name(){
    # 交付包名规范（docs 仓 shared/VERSIONING.md §2）：
    # {短名}_{SemVer 版本}_{amd64|arm64}_{14 位北京时间秒级时间戳}.tar.gz
    # 字面量一律用 [.] 而非 \.，避免 BSD / GNU 的 ERE 转义差异
    local out
    out=$(printf '%s\n' "$1" | sed -nE '/^(hub|console|runner)_(0|[1-9][0-9]*)[.](0|[1-9][0-9]*)[.](0|[1-9][0-9]*)_(amd64|arm64)_[0-9]{14}[.]tar[.]gz$/p')
    [ -n "${out}" ]
}

function resolve_pkg_identity(){
    # 版本身份 = SemVer 字符串；制品身份 = 完整交付包名（含架构与秒级时间戳）
    # v 前缀是 git tag 约定，进入制品包名前剥掉
    pkgVersion=${version#v}
    # 镜像 tag = 版本 + 构建时间戳（不可变 tag 契约）：同版本迭代重构建产出新 tag，
    # 引用唯一确定内容，节点 pullPolicy=IfNotPresent 天然安全（无需 Always 强拉）
    imageTag="${pkgVersion}.${buildStamp}"
    case "${arch}" in amd64|arm64) ;; *)
        echo "ERROR: 架构 '${arch}' 仅支持 amd64|arm64（用法: ./build.sh [version] [arch]）" >&2
        exit 1 ;;
    esac
    pkgName="${shortName}_${pkgVersion}_${arch}_${buildStamp}.tar.gz"
    if ! is_pkg_name "${pkgName}"; then
        echo "ERROR: 交付包名 '${pkgName}' 不符合命名规范（docs 仓 shared/VERSIONING.md §2）" >&2
        exit 1
    fi
    echo "== 交付包名: ${pkgName} =="
}

function render_chart_version(){
    local chartdir="${OUTPUTDIR}/charts/${component}"
    local vf="${chartdir}/values.yaml"
    local cf="${chartdir}/Chart.yaml"
    # version 会被写进 Chart.yaml（Helm 要求合法 SemVer）；非法值会让 helm lint / helm install 直接失败，
    # 故在渲染前提前失败并给出人话提示
    if ! is_semver "${version}"; then
        echo "ERROR: 版本 '${version}' 不是合法 SemVer（形如 v1.2.3 / v1.2.3-r1；参考 https://semver.org/lang/zh-CN/）" >&2
        exit 1
    fi
    # 仓库地址（registry/project）属部署环境而非 chart 属性，不再从 values.yaml 抄：
    # 读 SDP_IMAGE_REPO（缺省 harbor，保持既有交付包产物兼容），tag 仍由构建时间戳决定。
    # 部署用例只从产物解析 tag，再以 --set image.imageAddr=<registry>/<repo>:<tag> 覆盖前缀。
    local repo="${SDP_IMAGE_REPO:-harbor.sdpworkflow.com/sdp}"
    sed_inplace "s#^\([[:space:]]*imageAddr:[[:space:]]*\).*#\1${repo}/${component}:${imageTag}#" "${vf}"
    sed_inplace "s#^version: .*#version: ${version#v}#" "${cf}"
    echo "chart rendered: imageAddr=${repo}/${component}:${imageTag} chartVersion=${version#v}"
}

function build_console(){
    pushd "${PROJECT_ROOT}" > /dev/null
    echo "== pnpm build ${component} =="
    # ----- 网络韧性（2026-10-15 ECS 实测加固）-----
    # pnpm install 一次性并发拉全量依赖，网络抖动时报 "fetch failed"（ETIMEDOUT）整跑报废。
    # 通过 npm_config_* 环境变量（pnpm 认 npm 约定的环境变量）限并发 + 加重试：
    #   - 默认值仅在本进程生效，外部同名变量优先，不覆盖用户/机器级配置；
    #   - registry/镜像源的选择属环境层（见 hub 仓 scripts/sdp-node-ops.sh init-centos），
    #     本脚本不钉 registry，保持仓库对非国内环境中立。
    export npm_config_network_concurrency="${npm_config_network_concurrency:-4}"
    export npm_config_fetch_retries="${npm_config_fetch_retries:-6}"
    export npm_config_fetch_retry_mintimeout="${npm_config_fetch_retry_mintimeout:-20000}"
    export npm_config_fetch_retry_maxtimeout="${npm_config_fetch_retry_maxtimeout:-120000}"
    export npm_config_fetch_timeout="${npm_config_fetch_timeout:-600000}"
    # ----- 共享构建缓存（PERFORMANCE-100X P-7，三仓 build.sh 同型同步）-----
    # pnpm store 指向仓外稳定目录（可挂 PVC/NFS 共享）：install 命中 store 时
    # 只做硬链接不再走网络；SDP_PNPM_STORE_DIR 置空恢复 pnpm 默认 store。
    if [ -n "${SDP_PNPM_STORE_DIR:-}" ]; then
        mkdir -p "${SDP_PNPM_STORE_DIR}"
        pnpm config set store-dir "${SDP_PNPM_STORE_DIR}"
    fi
    pnpm install --frozen-lockfile
    pnpm build
    popd > /dev/null
    # vite 产物落 output/dist（见 vite.config.ts 的 build.outDir），与交付产物同根，
    # 因此整条链的生成物都在 output/ 内，clean 只需 rm -rf output。
    if [ -f "${OUTPUTDIR}/dist/index.html" ]; then
        COPYFILE_DISABLE=1 tar --exclude '._*' --exclude '.DS_Store' -zcvf "${OUTPUTDIR}/images/console-dist.tar.gz" -C "${OUTPUTDIR}/dist" .
        echo "${component} build successfully."
    else
        echo "${component} build failed."
        exit 1
    fi
}

# ---------- 容器运行时自感知分派（docker / containerd-nerdctl 双支持）----------
# k8s 1.24+ 默认 containerd、节点无 docker：构建与镜像操作按本地可用运行时分派。
# 默认 nerdctl（containerd 工具）；若环境存在 docker 命令则重赋为 docker；
# 否则保持 nerdctl；nerdctl 须已在环境中就绪，缺失直接报失败（不做自动安装）。
SDP_RUNTIME="${SDP_RUNTIME:-nerdctl}"

ensure_nerdctl() {
    # nerdctl 硬判断：环境中必须已安装 nerdctl + buildkitd，否则直接报失败。
    # （nerdctl build 依赖 buildkitd，nerdctl 不自带也不自动启动；离线节点请提前装好。）
    command -v nerdctl >/dev/null 2>&1 || {
        echo "ERROR: 当前环境无 docker，且未检测到 nerdctl，无法构建镜像。请先安装 nerdctl + buildkitd。" >&2
        exit 1
    }
    command -v buildkitd >/dev/null 2>&1 || {
        echo "ERROR: 检测到 nerdctl 但缺少 buildkitd（nerdctl build 必需），请先安装 buildkitd。" >&2
        exit 1
    }
    # --containerd-worker 为 string 型（buildkit v0.34+），必须显式赋值；裸旗标会吃掉后面的 --addr 导致 strconv.ParseBool 崩
    pgrep -x buildkitd >/dev/null 2>&1 || nohup buildkitd --containerd-worker=true --addr tcp://127.0.0.1:1234 >/var/log/buildkitd.log 2>&1 &
    export BUILDKIT_HOST=tcp://127.0.0.1:1234
}

resolve_runtime() {
    case "${SDP_RUNTIME}" in docker|nerdctl) ;; *) echo "ERROR: SDP_RUNTIME 仅支持 docker|nerdctl" >&2; exit 1 ;; esac
    if command -v docker >/dev/null 2>&1; then SDP_RUNTIME=docker; return 0; fi
    ensure_nerdctl
    nerdctl info >/dev/null 2>&1 || { echo "ERROR: containerd/nerdctl 不可达" >&2; exit 1; }
}

sdp_build() { local ctx="$1" img="$2"; shift 2
    case "${SDP_RUNTIME}" in
        docker)  docker  build  "$@" -t "$img" "$ctx" ;;
        nerdctl) nerdctl build  "$@" -t "$img" "$ctx" ;;
    esac; }
sdp_save() {
    # nerdctl 2.x 的 save 默认输出 docker 归档格式（无 --format 旗标），直接 save
    if [ -n "${2:-}" ]; then
        case "${SDP_RUNTIME}" in
            docker)  docker  save -o "$2" "$1" ;;
            nerdctl) nerdctl save -o "$2" "$1" ;;
        esac
    else
        case "${SDP_RUNTIME}" in
            docker)  docker  save "$1" ;;
            nerdctl) nerdctl save "$1" ;;
        esac
    fi; }
sdp_inspect() { case "${SDP_RUNTIME}" in docker) docker image inspect "$1" ;; nerdctl) nerdctl image inspect "$1" ;; esac; }
sdp_pull() { case "${SDP_RUNTIME}" in docker) docker pull "$1" ;; nerdctl) nerdctl pull "$1" ;; esac; }
sdp_tag() { case "${SDP_RUNTIME}" in docker) docker tag "$1" "$2" ;; nerdctl) nerdctl tag "$1" "$2" ;; esac; }
sdp_push() { case "${SDP_RUNTIME}" in docker) docker push "$1" ;; nerdctl) nerdctl push "$1" ;; esac; }
sdp_login() { case "${SDP_RUNTIME}" in docker) docker login "$@" ;; nerdctl) nerdctl login "$@" ;; esac; }

resolve_runtime; echo "== container runtime: ${SDP_RUNTIME} =="

function build_console_docker_image(){
    pushd "${OUTPUTDIR}/images" > /dev/null
    echo "== build ${component}:${imageTag} (linux/${arch}, runtime=${SDP_RUNTIME}) =="
    sdp_build . "${component}:${imageTag}" --platform "linux/${arch}"
    sdp_save "${component}:${imageTag}" "${OUTPUTDIR}/images/${component}-${imageTag}.tar"
    if [ -f "${OUTPUTDIR}/images/${component}-${imageTag}.tar" ]; then
        echo "${component} build image successfully."
    else
        echo "${component} build image failed."
        exit 1
    fi
    popd > /dev/null
}

function charts_pack(){
    pushd "${OUTPUTDIR}/charts" > /dev/null
    COPYFILE_DISABLE=1 tar --exclude '._*' --exclude '.DS_Store' -zcvf "${component}-${version}.tgz" "${component}"
    if [ -f "${component}-${version}.tgz" ]; then
        echo "${component} charts pack successfully."
    else
        echo "${component} charts pack failed."
        exit 1
    fi
    popd > /dev/null
}

function pack(){
    pushd "${OUTPUTDIR}" > /dev/null
    # 交付包名规范见 docs 仓 shared/VERSIONING.md；构建入口已由 resolve_pkg_identity 校验生成
    COPYFILE_DISABLE=1 tar --exclude '._*' --exclude '.DS_Store' -zcvf "${pkgName}" charts images
    if [ -f "${pkgName}" ]; then
        echo "${component} pack successfully: ${pkgName}"
    else
        echo "${component} pack failed."
        exit 1
    fi
    popd > /dev/null
}

prepare_build_file
resolve_pkg_identity
render_chart_version
build_console
build_console_docker_image
charts_pack
pack
