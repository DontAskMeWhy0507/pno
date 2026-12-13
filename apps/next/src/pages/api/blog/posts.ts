import { getServerAuthSession } from "@pno/auth";

import { canEditBlog } from "../../../modules/blog/auth";
import { createBlogPostsHandler } from "../../../modules/blog/posts-handler";
import { getSanityWriteClient } from "../../../modules/blog/write";

export default createBlogPostsHandler({
  getSession: (req, res) => getServerAuthSession({ req, res }),
  getClient: () => getSanityWriteClient(),
  isEditor: (email) => canEditBlog(email),
});
