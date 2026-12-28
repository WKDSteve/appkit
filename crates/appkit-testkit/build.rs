// The example page of `DemoEmbedded`, put into the kit the way an app does it with its built page.

use appkit_embed::{Folder, Pages};

fn main() {
    Pages::new("page")
        .folder(Folder::new("desk"))
        .folder(Folder::phone("phone").gzip())
        .write();
}
