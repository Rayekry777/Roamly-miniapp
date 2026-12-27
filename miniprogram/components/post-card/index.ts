import type { PostCard } from "../../types";
import { formatRelativeTime } from "../../utils/time";

Component({
  properties: {
    compact: { type: Boolean, value: false },
    post: { type: Object, value: {} },
    currentUserId: { type: String, value: "" },
    liking: { type: Boolean, value: false },
    following: { type: Boolean, value: false },
  },
  data: {
    displayTime: "",
    imageHeight: 340,
  },
  observers: {
    post(post: PostCard) {
      const first = post?.media?.[0];
      const ratio =
        first?.height && first?.width ? first.height / first.width : 1;
      this.setData({
        imageHeight: Math.round(340 * Math.max(0.78, Math.min(1.34, ratio))),
        displayTime: formatRelativeTime(post?.createdTime || ""),
      });
    },
  },
  methods: {
    onOpenPost() {
      this.triggerEvent("openpost", { id: this.post().id });
    },
    onOpenAuthor() {
      this.triggerEvent("openauthor", { id: this.post().author.id });
    },
    onOpenSection() {
      this.triggerEvent("opensection", { id: this.post().section.id });
    },
    onLike() {
      const post = this.post();
      this.triggerEvent("like", { id: post.id, liked: !post.likedByMe });
    },
    onComment() {
      this.triggerEvent("comment", { id: this.post().id });
    },
    onFollow() {
      const post = this.post();
      this.triggerEvent("follow", {
        authorId: post.author.id,
        followed: !post.followingAuthor,
      });
    },
    onOpenHighlight(event: WechatMiniprogram.CustomEvent<{ id: string }>) {
      this.triggerEvent("openhighlight", {
        postId: this.post().id,
        commentId: event.detail.id,
      });
    },
    onOpenHighlightAuthor(
      event: WechatMiniprogram.CustomEvent<{ id: string }>,
    ) {
      this.triggerEvent("openauthor", event.detail);
    },
    post(): PostCard {
      return this.data.post as PostCard;
    },
  },
});
