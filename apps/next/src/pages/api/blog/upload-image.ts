import { getServerAuthSession } from "@pno/auth";

import { canEditBlog } from "../../../modules/blog/auth";
import { createBlogUploadImageHandler } from "../../../modules/blog/upload-image-handler";
import { getSanityWriteClient } from "../../../modules/blog/write";

export const config = {
  api: {
    bodyParser: {
      sizeLimit: "10mb",
    },
  },
};

export default createBlogUploadImageHandler({
  getSession: (req, res) => getServerAuthSession({ req, res }),
  getClient: getSanityWriteClient,
  isEditor: canEditBlog,
});
