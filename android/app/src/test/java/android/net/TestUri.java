package android.net;

import android.os.Parcel;
import java.util.List;

/** Concrete Uri for local JVM tests that only need its text, without a mocking dependency. */
public final class TestUri extends Uri {
    private final String text;

    public TestUri(String text) {
        this.text = text;
    }

    @Override public String toString() { return text; }

    // Fail if a test accidentally depends on Android URI parsing rather than this text fixture.
    private UnsupportedOperationException unused() {
        return new UnsupportedOperationException("Only toString is supported by TestUri");
    }

    @Override public Builder buildUpon() { throw unused(); }
    @Override public boolean isHierarchical() { throw unused(); }
    @Override public boolean isRelative() { throw unused(); }
    @Override public String getScheme() { throw unused(); }
    @Override public String getSchemeSpecificPart() { throw unused(); }
    @Override public String getEncodedSchemeSpecificPart() { throw unused(); }
    @Override public String getAuthority() { throw unused(); }
    @Override public String getEncodedAuthority() { throw unused(); }
    @Override public String getUserInfo() { throw unused(); }
    @Override public String getEncodedUserInfo() { throw unused(); }
    @Override public String getHost() { throw unused(); }
    @Override public int getPort() { throw unused(); }
    @Override public String getPath() { throw unused(); }
    @Override public String getEncodedPath() { throw unused(); }
    @Override public List<String> getPathSegments() { throw unused(); }
    @Override public String getLastPathSegment() { throw unused(); }
    @Override public String getQuery() { throw unused(); }
    @Override public String getEncodedQuery() { throw unused(); }
    @Override public String getFragment() { throw unused(); }
    @Override public String getEncodedFragment() { throw unused(); }
    @Override public int describeContents() { return 0; }
    @Override public void writeToParcel(Parcel dest, int flags) { throw unused(); }
}
